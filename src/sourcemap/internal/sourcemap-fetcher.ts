const SOURCEMAPPING_URL_REGEX = /\/\/[#@]\s*sourceMappingURL=([^\s'"]+)\s*$/m;
export const MAX_MAP_SIZE_BYTES = 20 * 1024 * 1024; // 20MB

export type FetchResult =
  | { success: true; mapData: any }
  | {
      success: false;
      reason: "FETCH_FAILED" | "SIZE_EXCEEDED" | "INVALID_MAP" | "TIMEOUT";
      status?: number;
    };

export class SourceMapFetcher {
  /**
   * O(1) 判断脚本 URL 是否为可通过网络/内联拉取 SourceMap 的合法协议地址，
   * 过滤 <anonymous>、eval、blob:、javascript:、extensions::、wasm: 等虚拟地址。
   */
  public static isFetchableScriptUrl(scriptUrl: string): boolean {
    if (!scriptUrl || typeof scriptUrl !== "string") return false;
    const trimmed = scriptUrl.trim();
    return (
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("chrome-extension://")
    );
  }

  public static extractSourceMappingUrl(scriptContent: string): string | null {
    if (!scriptContent) return null;
    const match = scriptContent.match(SOURCEMAPPING_URL_REGEX);
    return match && match[1] ? match[1].trim() : null;
  }

  public static buildDefaultMapUrl(scriptUrl: string): string {
    if (!scriptUrl) return scriptUrl;
    if (scriptUrl.startsWith("data:")) {
      return scriptUrl;
    }
    try {
      const parsed = new URL(scriptUrl);
      const pathname = parsed.pathname.endsWith(".map")
        ? parsed.pathname
        : `${parsed.pathname}.map`;
      return `${parsed.protocol}//${parsed.host}${pathname}`;
    } catch {
      return `${scriptUrl}.map`;
    }
  }

  public static resolveMapUrl(
    scriptUrl: string,
    sourceMappingUrl: string
  ): string {
    if (sourceMappingUrl.startsWith("data:")) {
      return sourceMappingUrl;
    }
    try {
      return new URL(sourceMappingUrl, scriptUrl).toString();
    } catch {
      return this.buildDefaultMapUrl(scriptUrl);
    }
  }

  public static async fetchMap(
    mapUrlOrDataUri: string,
    timeoutMs = 5000
  ): Promise<FetchResult> {
    try {
      if (mapUrlOrDataUri.startsWith("data:")) {
        return this.parseDataUri(mapUrlOrDataUri);
      }

      if (!this.isFetchableScriptUrl(mapUrlOrDataUri)) {
        return { success: false, reason: "FETCH_FAILED" };
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let response: Response;
      try {
        response = await fetch(mapUrlOrDataUri, {
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        return {
          success: false,
          reason: "FETCH_FAILED",
          status: response.status,
        };
      }

      const contentType = (
        response.headers?.get?.("content-type") ?? ""
      ).toLowerCase();
      if (
        contentType.includes("javascript") ||
        contentType.includes("text/html")
      ) {
        return {
          success: false,
          reason: "INVALID_MAP",
          status: response.status,
        };
      }

      const contentLength = response.headers?.get?.("content-length");
      if (contentLength && parseInt(contentLength, 10) > MAX_MAP_SIZE_BYTES) {
        return { success: false, reason: "SIZE_EXCEEDED" };
      }

      const text = await response.text();
      if (text.length > MAX_MAP_SIZE_BYTES) {
        return { success: false, reason: "SIZE_EXCEEDED" };
      }

      let mapData: any;
      try {
        mapData = JSON.parse(text);
      } catch {
        return {
          success: false,
          reason: "INVALID_MAP",
          status: response.status,
        };
      }

      if (
        !mapData ||
        typeof mapData !== "object" ||
        typeof mapData.version !== "number" ||
        (!("mappings" in mapData) && !Array.isArray(mapData.sections))
      ) {
        return {
          success: false,
          reason: "INVALID_MAP",
          status: response.status,
        };
      }

      return { success: true, mapData };
    } catch (err: any) {
      if (err.name === "AbortError") {
        return { success: false, reason: "TIMEOUT" };
      }
      return { success: false, reason: "FETCH_FAILED" };
    }
  }

  private static parseDataUri(dataUri: string): FetchResult {
    try {
      const match = dataUri.match(
        /^data:application\/json;(?:charset=utf-8;)?base64,(.*)$/
      );
      if (match && match[1]) {
        const jsonStr = atob(match[1]);
        return { success: true, mapData: JSON.parse(jsonStr) };
      }
      const plainMatch = dataUri.match(/^data:application\/json,(.*)$/);
      if (plainMatch && plainMatch[1]) {
        const decoded = decodeURIComponent(plainMatch[1]);
        return { success: true, mapData: JSON.parse(decoded) };
      }
      return { success: false, reason: "INVALID_MAP" };
    } catch {
      return { success: false, reason: "INVALID_MAP" };
    }
  }
}
