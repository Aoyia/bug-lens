import {
  computeCenteredContainRect,
  computeDestinationContainRect,
  computeTopLeftInTabRect,
  type Rect2D,
  type ViewportSize,
} from "../../recording/video-viewport-geometry";

interface WorkerRenderer {
  readonly kind: "webgl2" | "canvas2d";
  render(frame: VideoFrame, src: Rect2D): VideoFrame;
  dispose(): void;
}

type WorkerStartMessage = {
  cmd: "start";
  readable: ReadableStream<VideoFrame>;
  writable: WritableStream<VideoFrame>;
  lockedWidth: number;
  lockedHeight: number;
  viewport: ViewportSize;
  tabSize?: ViewportSize;
};

type WorkerUpdateViewportMessage = {
  cmd: "update-viewport";
  viewport: ViewportSize;
  tabSize?: ViewportSize;
};

type WorkerStopMessage = {
  cmd: "stop";
};

type WorkerIncomingMessage =
  WorkerStartMessage | WorkerUpdateViewportMessage | WorkerStopMessage;

type LayoutMode = "centered" | "top-left-in-tab";

const PROBE_W = 64;
const PROBE_H = 40;
const NON_BLACK_RGB_SUM_THRESHOLD = 18;

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<WorkerIncomingMessage>) => void) | null;
  postMessage(message: unknown): void;
};

function createWebGL2Renderer(width: number, height: number): WorkerRenderer {
  const canvas = new OffscreenCanvas(width, height);
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    desynchronized: true,
    powerPreference: "high-performance",
  });
  if (!gl) {
    throw new Error("WebGL2 context unavailable");
  }

  const vsSrc = `#version 300 es
    in vec2 a_pos;
    in vec2 a_uv;
    out vec2 v_uv;
    void main() {
      gl_Position = vec4(a_pos, 0.0, 1.0);
      v_uv = a_uv;
    }
  `;
  const fsSrc = `#version 300 es
    precision mediump float;
    uniform sampler2D u_tex;
    uniform vec4 u_uvRect;
    in vec2 v_uv;
    out vec4 outColor;
    void main() {
      vec2 sampleUv = u_uvRect.xy + v_uv * u_uvRect.zw;
      outColor = texture(u_tex, sampleUv);
    }
  `;

  const compile = (type: number, source: string): WebGLShader => {
    const shader = gl.createShader(type);
    if (!shader) {
      throw new Error("Failed to create WebGL2 shader");
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || "Shader compile failed";
      gl.deleteShader(shader);
      throw new Error(log);
    }
    return shader;
  };

  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error("Failed to create WebGL2 program");
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || "Program link failed";
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  gl.useProgram(prog);

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  // Quad 顶点与 UV：UNPACK_FLIP_Y_WEBGL=false 时纹理 v=0 对应 VideoFrame 顶边
  const quad = new Float32Array([
    -1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, 1, 1, 1, 0,
  ]);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

  const aPos = gl.getAttribLocation(prog, "a_pos");
  const aUv = gl.getAttribLocation(prog, "a_uv");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(aUv);
  gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

  const uUvRect = gl.getUniformLocation(prog, "u_uvRect");

  return {
    kind: "webgl2",
    render(frame: VideoFrame, src: Rect2D): VideoFrame {
      const fw = Math.max(1, frame.displayWidth);
      const fh = Math.max(1, frame.displayHeight);
      const dst = computeDestinationContainRect(
        src.width,
        src.height,
        width,
        height
      );

      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        frame
      );

      // WebGL 视口原点在左下角，需要从顶部坐标系翻转
      const glY = height - dst.y - dst.height;
      gl.viewport(dst.x, glY, dst.width, dst.height);
      gl.uniform4f(
        uUvRect,
        src.x / fw,
        src.y / fh,
        src.width / fw,
        src.height / fh
      );

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      return new VideoFrame(canvas, {
        timestamp: frame.timestamp,
        duration: frame.duration ?? undefined,
      });
    },
    dispose(): void {
      try {
        if (tex) gl.deleteTexture(tex);
        if (buf) gl.deleteBuffer(buf);
        if (vao) gl.deleteVertexArray(vao);
        gl.deleteProgram(prog);
      } catch {
        // 忽略上下文销毁后的清理异常
      }
    },
  };
}

function createCanvas2DRenderer(width: number, height: number): WorkerRenderer {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
  if (!ctx) {
    throw new Error("Canvas2D context unavailable");
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";

  return {
    kind: "canvas2d",
    render(frame: VideoFrame, src: Rect2D): VideoFrame {
      const dst = computeDestinationContainRect(
        src.width,
        src.height,
        width,
        height
      );

      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(
        frame,
        src.x,
        src.y,
        src.width,
        src.height,
        dst.x,
        dst.y,
        dst.width,
        dst.height
      );

      return new VideoFrame(canvas, {
        timestamp: frame.timestamp,
        duration: frame.duration ?? undefined,
      });
    },
    dispose(): void {
      // Canvas2D 无显式 GPU 资源句柄需释放
    },
  };
}

let probeCanvas: OffscreenCanvas | undefined;
let probeCtx: OffscreenCanvasRenderingContext2D | null | undefined;
let stripCanvas: OffscreenCanvas | undefined;
let stripCtx: OffscreenCanvasRenderingContext2D | null | undefined;

function detectTopEdgeOffset(
  frame: VideoFrame,
  sampleX: number,
  maxScanY: number
): number | undefined {
  const scanH = Math.min(320, Math.max(2, Math.floor(maxScanY)));
  if (!stripCanvas) {
    stripCanvas = new OffscreenCanvas(1, 320);
    stripCtx = stripCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (!stripCtx) return undefined;

  const fw = Math.max(1, frame.displayWidth);
  const clampedX = Math.max(0, Math.min(fw - 1, Math.round(sampleX)));
  stripCtx.clearRect(0, 0, 1, scanH);
  stripCtx.drawImage(frame, clampedX, 0, 1, scanH, 0, 0, 1, scanH);
  const data = stripCtx.getImageData(0, 0, 1, scanH).data;
  for (let y = 0; y < scanH; y += 1) {
    const idx = y * 4;
    if (
      data[idx]! + data[idx + 1]! + data[idx + 2]! >
      NON_BLACK_RGB_SUM_THRESHOLD
    ) {
      return y;
    }
  }
  return undefined;
}

/**
 * 一次性低开销探针（64×40 缩略图）：区分居中 DevTools 布局与左上角嵌在桌面 Tab 表面内的仿真布局。
 */
function detectLayoutMode(
  frame: VideoFrame,
  viewport: ViewportSize,
  tabSize?: ViewportSize
): LayoutMode {
  if (
    !tabSize ||
    tabSize.width <= viewport.width + 2 ||
    tabSize.height <= viewport.height + 2
  ) {
    return "centered";
  }

  const fw = Math.max(1, frame.displayWidth);
  const fh = Math.max(1, frame.displayHeight);
  const centered = computeCenteredContainRect(
    fw,
    fh,
    viewport.width,
    viewport.height
  );

  if (centered.x < 8 && centered.y < 8) {
    return "centered";
  }

  if (!probeCanvas) {
    probeCanvas = new OffscreenCanvas(PROBE_W, PROBE_H);
    probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (!probeCtx) {
    return "centered";
  }

  probeCtx.drawImage(frame, 0, 0, PROBE_W, PROBE_H);
  const data = probeCtx.getImageData(0, 0, PROBE_W, PROBE_H).data;
  const isNonBlack = (px: number, py: number): boolean => {
    const cx = Math.max(0, Math.min(PROBE_W - 1, px));
    const cy = Math.max(0, Math.min(PROBE_H - 1, py));
    const idx = (cy * PROBE_W + cx) * 4;
    return (
      data[idx]! + data[idx + 1]! + data[idx + 2]! > NON_BLACK_RGB_SUM_THRESHOLD
    );
  };

  if (centered.x >= 8) {
    const leftX = Math.max(1, Math.floor((centered.x * 0.5 * PROBE_W) / fw));
    const rightX = Math.min(
      PROBE_W - 2,
      Math.floor(((fw - centered.x * 0.5) * PROBE_W) / fw)
    );
    const ys = [
      Math.floor(PROBE_H * 0.25),
      Math.floor(PROBE_H * 0.5),
      Math.floor(PROBE_H * 0.75),
    ];
    for (const py of ys) {
      if (isNonBlack(leftX, py) || isNonBlack(rightX, py)) {
        return "top-left-in-tab";
      }
    }
    return "centered";
  }

  const tabRect = computeCenteredContainRect(
    fw,
    fh,
    tabSize.width,
    tabSize.height
  );
  if (centered.y - tabRect.y >= 8) {
    const midMargin = (tabRect.y + centered.y) * 0.5;
    const topY = Math.max(0, Math.floor((midMargin * PROBE_H) / fh));
    const botY = Math.min(
      PROBE_H - 1,
      Math.floor(((fh - midMargin) * PROBE_H) / fh)
    );
    const xs = [
      Math.floor(PROBE_W * 0.25),
      Math.floor(PROBE_W * 0.5),
      Math.floor(PROBE_W * 0.75),
    ];
    for (const px of xs) {
      if (isNonBlack(px, topY) || isNonBlack(px, botY)) {
        return "top-left-in-tab";
      }
    }
  }

  return "centered";
}

function resolveSourceRect(
  frameWidth: number,
  frameHeight: number,
  viewport: ViewportSize,
  layoutMode: LayoutMode,
  tabSize?: ViewportSize,
  topEdgeOverride?: number
): Rect2D {
  if (
    layoutMode === "top-left-in-tab" &&
    tabSize &&
    tabSize.width > 0 &&
    tabSize.height > 0
  ) {
    const rect = computeTopLeftInTabRect(
      frameWidth,
      frameHeight,
      viewport.width,
      viewport.height,
      tabSize.width,
      tabSize.height
    );
    if (topEdgeOverride !== undefined && rect.x === 0) {
      const scale = rect.width / Math.max(1, viewport.width);
      const exactHeight = Math.min(
        Math.max(2, frameHeight - topEdgeOverride),
        Math.max(2, Math.round(viewport.height * scale))
      );
      return {
        x: rect.x,
        y: topEdgeOverride,
        width: rect.width,
        height: exactHeight,
      };
    }
    return rect;
  }
  return computeCenteredContainRect(
    frameWidth,
    frameHeight,
    viewport.width,
    viewport.height
  );
}

let running = false;
let currentViewport: ViewportSize = { width: 375, height: 667 };
let currentTabSize: ViewportSize | undefined;
let activeReader: ReadableStreamDefaultReader<VideoFrame> | undefined;
let activeWriter: WritableStreamDefaultWriter<VideoFrame> | undefined;
let activeRenderer: WorkerRenderer | undefined;

let inputFrames = 0;
let emittedFrames = 0;
let errorCount = 0;
let rendererKind: "webgl2" | "canvas2d" = "webgl2";

workerScope.onmessage = async (event: MessageEvent<WorkerIncomingMessage>) => {
  const msg = event.data;
  if (!msg) return;

  try {
    if (msg.cmd === "update-viewport") {
      if (
        Number.isFinite(msg.viewport?.width) &&
        msg.viewport.width > 0 &&
        Number.isFinite(msg.viewport?.height) &&
        msg.viewport.height > 0
      ) {
        currentViewport = {
          width: msg.viewport.width,
          height: msg.viewport.height,
        };
      }
      if (
        msg.tabSize &&
        Number.isFinite(msg.tabSize.width) &&
        msg.tabSize.width > 0 &&
        Number.isFinite(msg.tabSize.height) &&
        msg.tabSize.height > 0
      ) {
        currentTabSize = {
          width: msg.tabSize.width,
          height: msg.tabSize.height,
        };
      }
      return;
    }

    if (msg.cmd === "stop") {
      running = false;
      try {
        await activeReader?.cancel();
      } catch {}
      try {
        await activeWriter?.close();
      } catch {}
      activeRenderer?.dispose();
      activeRenderer = undefined;
      activeReader = undefined;
      activeWriter = undefined;
      workerScope.postMessage({
        type: "stopped",
        stats: { inputFrames, emittedFrames, errorCount, rendererKind },
      });
      return;
    }

    if (msg.cmd === "start") {
      currentViewport = {
        width: Math.max(1, msg.viewport.width),
        height: Math.max(1, msg.viewport.height),
      };
      currentTabSize =
        msg.tabSize && msg.tabSize.width > 0 && msg.tabSize.height > 0
          ? { width: msg.tabSize.width, height: msg.tabSize.height }
          : undefined;
      inputFrames = 0;
      emittedFrames = 0;
      errorCount = 0;

      const width = msg.lockedWidth;
      const height = msg.lockedHeight;

      try {
        activeRenderer = createWebGL2Renderer(width, height);
      } catch {
        activeRenderer = createCanvas2DRenderer(width, height);
      }
      rendererKind = activeRenderer.kind;

      activeReader = msg.readable.getReader();
      activeWriter = msg.writable.getWriter();
      running = true;

      workerScope.postMessage({ type: "ready", rendererKind });

      let didFallbackTo2d = activeRenderer.kind === "canvas2d";
      let cachedLayoutKey = "";
      let cachedLayoutMode: LayoutMode = "centered";
      let cachedTopEdgeOverride: number | undefined;
      let probeFramesRemaining = 0;

      while (running) {
        const { value: frame, done } = await activeReader.read();
        if (done || !frame) break;
        inputFrames += 1;

        const fw = Math.max(1, frame.displayWidth);
        const fh = Math.max(1, frame.displayHeight);
        const layoutKey = `${fw}x${fh}|${currentViewport.width}x${currentViewport.height}|${currentTabSize?.width ?? 0}x${currentTabSize?.height ?? 0}`;
        if (layoutKey !== cachedLayoutKey) {
          cachedLayoutKey = layoutKey;
          probeFramesRemaining = 5;
        }
        if (probeFramesRemaining === 5 || probeFramesRemaining === 1) {
          cachedLayoutMode = detectLayoutMode(
            frame,
            currentViewport,
            currentTabSize
          );
          if (cachedLayoutMode === "top-left-in-tab" && currentTabSize) {
            const baseRect = computeTopLeftInTabRect(
              fw,
              fh,
              currentViewport.width,
              currentViewport.height,
              currentTabSize.width,
              currentTabSize.height
            );
            cachedTopEdgeOverride = detectTopEdgeOffset(
              frame,
              baseRect.x + Math.floor(baseRect.width * 0.5),
              Math.floor(fh * 0.25)
            );
          } else {
            cachedTopEdgeOverride = undefined;
          }
        }
        if (probeFramesRemaining > 0) {
          probeFramesRemaining -= 1;
        }

        const srcRect = resolveSourceRect(
          fw,
          fh,
          currentViewport,
          cachedLayoutMode,
          currentTabSize,
          cachedTopEdgeOverride
        );

        let outFrame: VideoFrame | undefined;
        try {
          try {
            outFrame = activeRenderer.render(frame, srcRect);
          } catch (renderErr) {
            if (!didFallbackTo2d) {
              didFallbackTo2d = true;
              activeRenderer.dispose();
              activeRenderer = createCanvas2DRenderer(width, height);
              rendererKind = "canvas2d";
              outFrame = activeRenderer.render(frame, srcRect);
            } else {
              throw renderErr;
            }
          }
          await activeWriter.write(outFrame);
          emittedFrames += 1;
        } catch {
          errorCount += 1;
        } finally {
          if (outFrame) {
            try {
              outFrame.close();
            } catch {}
          }
          try {
            frame.close();
          } catch {}
        }
      }
    }
  } catch (err) {
    workerScope.postMessage({
      type: "error",
      error: String(err instanceof Error ? err.message : err),
    });
  }
};
