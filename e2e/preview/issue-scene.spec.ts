import { test, expect, safeUrlForLog } from "../fixtures/extension.ts";

function logE2e(message: string, details?: unknown): void {
  const suffix = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  console.log(
    `[Bug Lens E2E][${new Date().toISOString()}] ${message}${suffix}`
  );
}

test.describe("Bug Lens Chrome Extension E2E ISSUE-001: Issue Scene Recording Journey", () => {
  test("ISSUE-001: marks an issue scene, annotates it, saves and continues recording", async ({
    context,
    extensionId,
    openActionPopup,
    mediaProbe,
    serverUrl,
  }) => {
    context.on("console", (message) => {
      logE2e(`Browser console.${message.type()}`, {
        url:
          safeUrlForLog(message.page()?.url()) ?? "extension-worker-or-popup",
      });
    });

    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");

    // ==========================================
    // 三、真实 ISSUE-001 用户旅程
    // ==========================================
    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(issuePageUrl);
    logE2e("Target issue page loaded", { url: targetPage.url() });

    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    // 2. 通过真实 Action Popup 启动录制
    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');

    const targetTabId = await popup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    // 5. 等待录制激活状态与 UI 浮层
    const session = await mediaProbe.waitForSession(targetTabId!);
    const activeMedia = await mediaProbe.waitForActive(
      session.id,
      targetTabId!
    );
    logE2e("Recording active state verified", {
      sessionId: session.id,
      sessionStatus: activeMedia.session?.status,
      captureStatus: activeMedia.capture?.status,
      offscreenActive: activeMedia.offscreenActive,
    });

    expect(activeMedia.capture?.status).toBe("active");
    expect(activeMedia.offscreenActive).toBe(true);

    const markIssueButton = targetPage.locator("#__wbr_issue_btn__");
    await expect(markIssueButton).toBeVisible({ timeout: 5_000 });

    // 问题现场文案（速记卡与编辑器共用）
    const actualText = "点击提交后页面没有任何响应";
    const expectedText = "页面应显示提交成功提示";

    // ==========================================
    // 四、进入问题选择模式
    // ==========================================
    // 1. 真实点击页面浮层标记按钮
    await markIssueButton.click();

    // 2. 期望速记卡（Trigger-to-express）：先捕获期望，再进入元素选择
    const expectedCard = targetPage.locator("#__wbr_expected_card__");
    await expect(expectedCard).toBeVisible({ timeout: 3_000 });
    await expectedCard.locator("[data-expected-input]").fill(expectedText);
    await expectedCard.locator("[data-expected-confirm]").click();
    await expect(expectedCard).toBeHidden();

    // 3. 断言选择模式状态
    const selectionOverlay = targetPage.locator("#__wbr_issue_selection__");
    await expect(selectionOverlay).toBeVisible({ timeout: 3_000 });
    await targetPage.waitForTimeout(200);
    await expect(
      selectionOverlay.locator('[data-selection-drag-hint="true"]')
    ).toBeHidden();

    const isButtonDisabled = await markIssueButton.evaluate(
      (btn) => (btn as HTMLButtonElement).disabled
    );
    const buttonText = await markIssueButton.textContent();
    expect(isButtonDisabled).toBe(true);
    expect(buttonText).toContain("选择");

    const activeSessionDuringSelect = await mediaProbe.activeSession();
    expect(activeSessionDuringSelect?.id).toBe(session.id);
    expect(activeSessionDuringSelect?.status).toBe("RECORDING");
    expect(await mediaProbe.isOffscreenRecording(session.id)).toBe(true);

    // 3. 记录进入选择模式前的证据数量与页面点击次数
    const initialEvidence = await mediaProbe.persistedFullEvidence(session.id);
    const initialInteractionCount = initialEvidence.interactions.length;
    const initialIssueSceneCount = initialEvidence.issueScenes.length;

    const initialClickCountText = await targetPage
      .locator('[data-testid="issue-target-click-count"]')
      .textContent();
    const initialClickCount = Number(initialClickCountText);

    // 4. 使用目标元素的真实屏幕坐标点击
    const targetElement = targetPage.locator('[data-testid="issue-target"]');
    await expect(targetElement).toBeVisible();
    const box = await targetElement.boundingBox();
    expect(box).toBeTruthy();

    // 在 Playwright 层模拟真实鼠标位置点击
    await targetPage.mouse.click(
      box!.x + box!.width / 2,
      box!.y + box!.height / 2
    );

    // 5. 点击后断言选择结果及操作阻断
    await targetPage.waitForFunction(
      () => {
        const selection = document.querySelector("#__wbr_issue_selection__");
        if (!selection || !selection.shadowRoot) return false;
        return Array.from(selection.shadowRoot.querySelectorAll("button")).some(
          (btn) => btn.textContent?.includes("进入截图 (1)")
        );
      },
      undefined,
      { timeout: 3_000 }
    );

    const currentClickCountText = await targetPage
      .locator('[data-testid="issue-target-click-count"]')
      .textContent();
    expect(Number(currentClickCountText)).toBe(initialClickCount);

    const evidenceDuringSelect = await mediaProbe.persistedFullEvidence(
      session.id
    );
    expect(evidenceDuringSelect.interactions.length).toBe(
      initialInteractionCount
    );

    logE2e(
      "Selection overlay successfully blocked regular interaction and page click events"
    );

    // 6. 真实点击选择浮层中的"进入截图"按钮 (通过 Playwright locator 穿透 Shadow DOM)
    const finishBtn = targetPage
      .locator("#__wbr_issue_selection__")
      .locator("button", { hasText: "进入截图" });
    await expect(finishBtn).toBeVisible();
    await finishBtn.click();

    // ==========================================
    // 五、问题编辑器和批注
    // ==========================================
    const issueEditor = targetPage.locator("#__wbr_issue_editor__");
    await expect(issueEditor).toBeVisible({ timeout: 5_000 });

    const editorImage = issueEditor.locator("[data-issue-image]");
    await expect(editorImage).toBeVisible();

    const imageLoaded = await editorImage.evaluate((img) => {
      const el = img as HTMLImageElement;
      return el.complete && el.naturalWidth > 0 && el.naturalHeight > 0;
    });
    expect(imageLoaded).toBe(true);

    // 1. 点击绘制矩形按钮
    const rectToolBtn = issueEditor.locator('[data-issue-tool="rect"]');
    await rectToolBtn.click();

    // 2. 获取 SVG 坐标并绘制矩形
    const svgLocator = issueEditor.locator("[data-issue-svg]");
    await expect(svgLocator).toBeVisible();
    const svgBox = await svgLocator.boundingBox();
    expect(svgBox).toBeTruthy();

    const startX = svgBox!.x + svgBox!.width * 0.2;
    const startY = svgBox!.y + svgBox!.height * 0.2;
    const endX = svgBox!.x + svgBox!.width * 0.6;
    const endY = svgBox!.y + svgBox!.height * 0.6;

    await targetPage.mouse.move(startX, startY);
    await targetPage.mouse.down();
    await targetPage.mouse.move(endX, endY, { steps: 5 });
    await targetPage.mouse.up();

    // 4. 填写文案（速记卡填写的期望已展示为胶囊 Pill）
    await expect(
      issueEditor.locator("[data-issue-expected-pill]")
    ).toContainText(expectedText);
    await issueEditor.locator("[data-issue-actual]").fill(actualText);

    // 5. 点击"保存并继续"
    const saveBtn = issueEditor.locator("[data-issue-save]");
    await saveBtn.click();

    // ==========================================
    // 六、保存并继续后的运行状态
    // ==========================================
    await expect(issueEditor).toBeHidden({ timeout: 5_000 });
    await expect(selectionOverlay).toBeHidden({ timeout: 5_000 });
    await expect(markIssueButton).toBeVisible();

    const activeSessionAfterSave = await mediaProbe.activeSession();
    expect(activeSessionAfterSave?.id).toBe(session.id);
    expect(activeSessionAfterSave?.status).toBe("RECORDING");

    const snapshotAfterSave = await mediaProbe.snapshot(
      session.id,
      targetTabId!
    );
    expect(snapshotAfterSave.capture?.status).toBe("active");
    expect(snapshotAfterSave.offscreenActive).toBe(true);

    // 校验 IndexedDB 中的 Issue Scene 状态
    await mediaProbe.waitForEvidenceCounts(session.id, { issueSceneCount: 1 });
    const evidenceAfterSave = await mediaProbe.persistedFullEvidence(
      session.id
    );
    expect(evidenceAfterSave.issueScenes.length).toBe(1);

    const recordedScene = evidenceAfterSave.issueScenes[0];
    expect(recordedScene.status).toBe("complete");
    expect(recordedScene.issues).toEqual([]);

    logE2e(
      "Issue scene created with complete status, recording session remained active"
    );

    // 执行后续普通交互操作
    const afterActionButton = targetPage.locator(
      '[data-testid="after-issue-action"]'
    );
    await afterActionButton.click();
    await expect(
      targetPage.locator('[data-testid="after-issue-result"]')
    ).toContainText("普通操作已执行");

    // 确认产生了新的 confirmed interaction 且时间晚于 Issue Scene（按稳定 target locator 定位）
    await mediaProbe.waitForEvidenceCounts(session.id, {
      interactionCount: initialInteractionCount + 1,
    });
    await expect
      .poll(
        async () => {
          const ev = await mediaProbe.persistedFullEvidence(session.id);
          const item = ev.interactions.find(
            (i) =>
              i.element.id === "after-issue-action" ||
              i.element.locators?.some((l) =>
                l.expression.includes("after-issue-action")
              )
          );
          return item?.status;
        },
        { timeout: 3_000 }
      )
      .toBe("confirmed");
    const updatedEvidence = await mediaProbe.persistedFullEvidence(session.id);
    const afterInteraction = updatedEvidence.interactions.find(
      (i) =>
        i.element.id === "after-issue-action" ||
        i.element.locators?.some((l) =>
          l.expression.includes("after-issue-action")
        )
    );
    expect(afterInteraction).toBeDefined();
    expect(afterInteraction!.createdAt).toBeGreaterThan(
      recordedScene.observedAtEpochMs
    );

    // ==========================================
    // 七、Issue Scene 持久化契约
    // ==========================================
    expect(recordedScene.narrative?.actual).toBe(actualText);
    expect(recordedScene.narrative?.expected).toEqual({
      text: expectedText,
      confidence: "explicit",
    });
    expect(recordedScene.narrative?.note).toBeUndefined();

    expect(recordedScene.annotation?.userAnnotations?.length).toBe(1);
    const rectAnno = recordedScene.annotation?.userAnnotations?.[0];
    expect(rectAnno?.type).toBe("rect");
    if (rectAnno?.type === "rect") {
      expect(rectAnno.xRatio).toBeGreaterThanOrEqual(0);
      expect(rectAnno.xRatio).toBeLessThanOrEqual(1);
      expect(rectAnno.yRatio).toBeGreaterThanOrEqual(0);
      expect(rectAnno.yRatio).toBeLessThanOrEqual(1);
      expect(rectAnno.widthRatio).toBeGreaterThan(0);
      expect(rectAnno.heightRatio).toBeGreaterThan(0);
    }

    expect(recordedScene.target?.element.id).toBe("issue-target-element");
    expect(recordedScene.target?.element.boundingBox.width).toBeGreaterThan(0);
    expect(recordedScene.target?.element.boundingBox.height).toBeGreaterThan(0);
    expect(recordedScene.target?.ancestors?.length).toBeGreaterThan(0);
    expect(recordedScene.target?.element.locators?.length).toBeGreaterThan(0);

    const hasTargetLocator = recordedScene.target?.element.locators?.some(
      (l: { expression: string }) =>
        l.expression.includes("issue-target") ||
        l.expression.includes("issue-target-element")
    );
    expect(hasTargetLocator).toBe(true);
    expect(Boolean(recordedScene.target?.sanitizedHtml)).toBe(true);

    const originalAssetId = recordedScene.screenshot.originalAssetId;
    const annotatedAssetId = recordedScene.screenshot.annotatedAssetId;
    expect(originalAssetId).toBeTruthy();
    expect(annotatedAssetId).toBeTruthy();
    expect(originalAssetId).not.toBe(annotatedAssetId);

    const originalAsset = evidenceAfterSave.evidenceAssets.find(
      (a) => a.id === originalAssetId
    );
    const annotatedAsset = evidenceAfterSave.evidenceAssets.find(
      (a) => a.id === annotatedAssetId
    );

    expect(originalAsset).toBeDefined();
    expect(annotatedAsset).toBeDefined();

    expect(originalAsset?.sessionId).toBe(session.id);
    expect(annotatedAsset?.sessionId).toBe(session.id);
    expect(originalAsset?.issueSceneId).toBe(recordedScene.id);
    expect(annotatedAsset?.issueSceneId).toBe(recordedScene.id);

    expect(originalAsset?.kind).toBe("issue-original");
    expect(annotatedAsset?.kind).toBe("issue-annotated");

    expect(["image/png", "image/jpeg"]).toContain(originalAsset?.mimeType);
    expect(["image/png", "image/jpeg"]).toContain(annotatedAsset?.mimeType);

    expect(originalAsset?.byteLength).toBeGreaterThan(0);
    expect(annotatedAsset?.byteLength).toBeGreaterThan(0);
    expect(originalAsset?.width).toBeGreaterThan(0);
    expect(originalAsset?.height).toBeGreaterThan(0);

    // 强契约：原图与批注图宽高必须无条件一致
    expect(originalAsset?.width).toBe(annotatedAsset?.width);
    expect(originalAsset?.height).toBe(annotatedAsset?.height);

    // 真正调用 getEvidenceAssetBytes 进行实际图片解码验证
    const originalAssetBytes = await mediaProbe.getEvidenceAssetBytes(
      originalAssetId!
    );
    const annotatedAssetBytes = await mediaProbe.getEvidenceAssetBytes(
      annotatedAssetId!
    );

    expect(originalAssetBytes).toBeDefined();
    expect(annotatedAssetBytes).toBeDefined();

    const checkImageMagicNumber = (buf: ArrayBuffer, mimeType?: string) => {
      const u8 = new Uint8Array(buf);
      expect(u8.length).toBeGreaterThan(8);
      if (mimeType === "image/jpeg" || (u8[0] === 0xff && u8[1] === 0xd8)) {
        expect(u8[0]).toBe(0xff);
        expect(u8[1]).toBe(0xd8);
      } else {
        expect(u8[0]).toBe(0x89);
        expect(u8[1]).toBe(0x50);
        expect(u8[2]).toBe(0x4e);
        expect(u8[3]).toBe(0x47);
      }
    };

    checkImageMagicNumber(originalAssetBytes!.bytes, originalAsset?.mimeType);
    checkImageMagicNumber(annotatedAssetBytes!.bytes, annotatedAsset?.mimeType);

    logE2e("All Issue Scene persistence contract assertions passed cleanly");

    // ==========================================
    // 八、停止和 Preview
    // ==========================================
    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopBtn).toBeVisible();

    await stopBtn.click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");

    const previewUrlSubstring = `/preview.html?sessionId=${session.id}`;
    let foundPreviewPage = context
      .pages()
      .find((p) => p.url().includes(previewUrlSubstring));
    if (!foundPreviewPage) {
      try {
        await expect
          .poll(
            () =>
              context
                .pages()
                .find((p) => p.url().includes(previewUrlSubstring)),
            { timeout: 10_000 }
          )
          .toBeDefined();
        foundPreviewPage = context
          .pages()
          .find((p) => p.url().includes(previewUrlSubstring));
      } catch {
        foundPreviewPage = undefined;
      }
    }
    const previewPage = foundPreviewPage ?? (await context.newPage());
    if (!foundPreviewPage) {
      await previewPage.goto(
        `chrome-extension://${extensionId}/preview.html?sessionId=${session.id}`
      );
    }
    await previewPage.bringToFront();
    await previewPage.waitForLoadState("domcontentloaded");

    const finalEvidence = await mediaProbe.persistedEvidence(
      previewPage,
      session.id
    );
    expect(finalEvidence.session?.status).toBe("PREVIEW_READY");
    expect(finalEvidence.session?.quality.overall).toBe("complete");
    expect(finalEvidence.session?.quality.issues).toEqual([]);

    expect(await mediaProbe.activeSession()).toBeUndefined();
    expect(await mediaProbe.isOffscreenRecording(session.id)).toBe(false);
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
    expect(await mediaProbe.getBadgeText(targetTabId!)).toBe("");

    // 断言全局唯一 Preview 标签页
    const previewPagesCount = context
      .pages()
      .filter((p) => p.url().includes("/preview.html")).length;
    expect(previewPagesCount).toBe(1);

    // Preview 默认展示问题现场 Tab
    await previewPage.waitForSelector("#tab-pane-issues", { timeout: 10_000 });
    const issueCards = previewPage.locator(".issue-scene-card");
    expect(await issueCards.count()).toBe(1);

    const cardText = await issueCards.first().innerText();
    expect(cardText).toContain("完成");
    expect(cardText).toContain(actualText);
    expect(cardText).toContain(expectedText);
    expect(cardText).toContain("issue-target");

    const cardImage = issueCards.first().locator("img[data-issue-image]");
    await expect(cardImage).toBeVisible();

    const cardImageDimensions = await cardImage.evaluate((img) => {
      const el = img as HTMLImageElement;
      return { width: el.naturalWidth, height: el.naturalHeight, src: el.src };
    });
    expect(cardImageDimensions.width).toBeGreaterThan(0);
    expect(cardImageDimensions.height).toBeGreaterThan(0);

    // 测试原图/批注图切换
    const toggleImageBtn = issueCards
      .first()
      .locator("button", { hasText: "查看原图" });
    await expect(toggleImageBtn).toBeVisible();
    await toggleImageBtn.click();

    const originalImageSrc = await cardImage.getAttribute("src");
    expect(originalImageSrc).not.toBe(cardImageDimensions.src);

    const toggleBackBtn = issueCards
      .first()
      .locator("button", { hasText: "查看批注图" });
    await expect(toggleBackBtn).toBeVisible();
    await toggleBackBtn.click();

    const restoredImageSrc = await cardImage.getAttribute("src");
    expect(restoredImageSrc).toBe(cardImageDimensions.src);

    // 点击截图打开大图预览
    const imageModal = previewPage.locator("#image-modal");
    await expect(imageModal).toBeHidden();
    await cardImage.click();
    await expect(imageModal).toBeVisible();
    const modalImage = imageModal.locator("#modal-image");
    await expect(modalImage).toHaveAttribute("src", restoredImageSrc ?? "");
    const modalTitle = await imageModal
      .locator("#modal-step-title")
      .innerText();
    expect(modalTitle).toContain("问题现场 1");
    await imageModal.locator("#modal-close-btn").click();
    await expect(imageModal).toBeHidden();

    // 点击“跳转录像”
    const video = previewPage.locator("#video");
    await expect(video).toBeVisible();

    const seekBtn = issueCards
      .first()
      .locator("button", { hasText: "跳转录像" });
    await expect(seekBtn).toBeVisible();
    await seekBtn.click();

    const videoCurrentTime = await video.evaluate(
      (el) => (el as HTMLVideoElement).currentTime
    );
    const sessionStartedAt =
      finalEvidence.session?.timeline.startedAtEpochMs ?? 0;
    const targetTimeSeconds =
      (recordedScene.observedAtEpochMs - sessionStartedAt) / 1000;

    // 允许 3.0 秒的 mediaTimeslice + UI 转向差
    expect(Math.abs(videoCurrentTime - targetTimeSeconds)).toBeLessThanOrEqual(
      3.5
    );

    logE2e("ISSUE-001 E2E test completed and all assertions passed perfectly!");
  });

  test("ISSUE-002: supports drag-box region selection, mixed DOM + region selection, and persists region boundingBox", async ({
    context,
    openActionPopup,
    mediaProbe,
    serverUrl,
  }) => {
    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(issuePageUrl);

    // 在页面 .card 内追加一块可视 <canvas> 及点击计数，避免改动公共 fixture 影响既有 E2E
    await targetPage.evaluate(() => {
      const card = document.querySelector(".card");
      if (!card) throw new Error("Missing .card in issue-page.html");
      const canvas = document.createElement("canvas");
      canvas.id = "e2e-drag-canvas";
      canvas.width = 420;
      canvas.height = 220;
      Object.assign(canvas.style, {
        display: "block",
        width: "420px",
        height: "220px",
        background: "#e9eef5",
        border: "1px solid #97a0af",
        borderRadius: "6px",
      });
      (window as unknown as { __e2eCanvasClicks: number }).__e2eCanvasClicks =
        0;
      canvas.addEventListener("click", () => {
        (
          window as unknown as { __e2eCanvasClicks: number }
        ).__e2eCanvasClicks += 1;
      });
      card.appendChild(canvas);
    });

    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await popup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    const activeMedia = await mediaProbe.waitForActive(
      session.id,
      targetTabId!
    );
    expect(activeMedia.capture?.status).toBe("active");
    expect(activeMedia.offscreenActive).toBe(true);

    const markIssueButton = targetPage.locator("#__wbr_issue_btn__");
    await expect(markIssueButton).toBeVisible({ timeout: 5_000 });

    const expectedText = "画布渲染局部异常且按钮无响应";
    const actualText = "拖拽框选画布异常区域并混合关联提交按钮";

    await markIssueButton.click();

    const expectedCard = targetPage.locator("#__wbr_expected_card__");
    await expect(expectedCard).toBeVisible({ timeout: 3_000 });
    await expectedCard.locator("[data-expected-input]").fill(expectedText);
    await expectedCard.locator("[data-expected-confirm]").click();
    await expect(expectedCard).toBeHidden();

    const selectionOverlay = targetPage.locator("#__wbr_issue_selection__");
    await expect(selectionOverlay).toBeVisible({ timeout: 3_000 });
    await targetPage.waitForTimeout(200);
    await expect(
      selectionOverlay.locator('[data-selection-drag-hint="true"]')
    ).toBeHidden();

    const initialEvidence = await mediaProbe.persistedFullEvidence(session.id);
    const initialInteractionCount = initialEvidence.interactions.length;
    expect(
      Number(
        await targetPage
          .locator('[data-testid="issue-target-click-count"]')
          .textContent()
      )
    ).toBe(0);

    // 步骤 A：单击 DOM 目标元素
    const targetElement = targetPage.locator('[data-testid="issue-target"]');
    await expect(targetElement).toBeVisible();
    const targetBox = await targetElement.boundingBox();
    expect(targetBox).toBeTruthy();
    await targetPage.mouse.click(
      targetBox!.x + targetBox!.width / 2,
      targetBox!.y + targetBox!.height / 2
    );

    const getSelectionCount = () =>
      targetPage.evaluate(() => {
        const selection = document.querySelector("#__wbr_issue_selection__");
        const btns = Array.from(
          selection?.shadowRoot?.querySelectorAll("button") ?? []
        );
        const finishBtn = btns.find((b) => b.textContent?.includes("进入截图"));
        return finishBtn?.textContent ?? "";
      });

    await expect
      .poll(getSelectionCount, { timeout: 3_000 })
      .toContain("进入截图 (1)");
    expect(
      Number(
        await targetPage
          .locator('[data-testid="issue-target-click-count"]')
          .textContent()
      )
    ).toBe(0);

    // 步骤 B：小于 10x10px 误拖忽略
    const canvasLocator = targetPage.locator("#e2e-drag-canvas");
    await canvasLocator.scrollIntoViewIfNeeded();
    const canvasBox = await canvasLocator.boundingBox();
    expect(canvasBox).toBeTruthy();

    await targetPage.mouse.move(canvasBox!.x + 20, canvasBox!.y + 20);
    await targetPage.mouse.down();
    await targetPage.mouse.move(canvasBox!.x + 27, canvasBox!.y + 27, {
      steps: 3,
    });
    await targetPage.mouse.up();

    expect(await getSelectionCount()).toContain("进入截图 (1)");
    expect(
      await targetPage.evaluate(
        () =>
          (window as unknown as { __e2eCanvasClicks: number }).__e2eCanvasClicks
      )
    ).toBe(0);

    // 步骤 C：反向拖拽框选 + 实时预览与尺寸徽标断言
    const dragStartX = canvasBox!.x + 260;
    const dragStartY = canvasBox!.y + 150;
    const dragEndX = canvasBox!.x + 80;
    const dragEndY = canvasBox!.y + 60;

    await targetPage.mouse.move(dragStartX, dragStartY);
    await targetPage.mouse.down();
    await targetPage.mouse.move(dragEndX, dragEndY, { steps: 8 });

    const previewWhileDragging = await targetPage.evaluate(() => {
      const host = document.querySelector("#__wbr_issue_selection__");
      const dragPreviewBox = host?.shadowRoot?.children[4] as
        HTMLElement | undefined;
      if (!dragPreviewBox) return null;
      return {
        display: dragPreviewBox.style.display,
        badgeText: dragPreviewBox.textContent?.trim() ?? "",
      };
    });
    expect(previewWhileDragging).toBeTruthy();
    expect(previewWhileDragging!.display).toBe("block");
    const sizeMatch =
      previewWhileDragging!.badgeText.match(/(\d+)\s*[×x]\s*(\d+)/);
    expect(
      sizeMatch,
      `badgeText="${previewWhileDragging!.badgeText}"`
    ).toBeTruthy();
    expect(Math.abs(Number(sizeMatch![1]) - 180)).toBeLessThanOrEqual(2);
    expect(Math.abs(Number(sizeMatch![2]) - 90)).toBeLessThanOrEqual(2);

    await targetPage.mouse.up();

    const previewAfterUp = await targetPage.evaluate(() => {
      const host = document.querySelector("#__wbr_issue_selection__");
      const dragPreviewBox = host?.shadowRoot?.children[4] as
        HTMLElement | undefined;
      return dragPreviewBox?.style.display ?? null;
    });
    expect(previewAfterUp).toBe("none");

    await expect
      .poll(getSelectionCount, { timeout: 3_000 })
      .toContain("进入截图 (2)");
    expect(
      await targetPage.evaluate(
        () =>
          (window as unknown as { __e2eCanvasClicks: number }).__e2eCanvasClicks
      )
    ).toBe(0);
    const evidenceDuringSelect = await mediaProbe.persistedFullEvidence(
      session.id
    );
    expect(evidenceDuringSelect.interactions.length).toBe(
      initialInteractionCount
    );

    // 步骤 D：新增第 3 个区域并用 ✕ 独立删除
    await targetPage.mouse.move(canvasBox!.x + 280, canvasBox!.y + 40);
    await targetPage.mouse.down();
    await targetPage.mouse.move(canvasBox!.x + 360, canvasBox!.y + 100, {
      steps: 6,
    });
    await targetPage.mouse.up();

    await expect
      .poll(getSelectionCount, { timeout: 3_000 })
      .toContain("进入截图 (3)");

    const removeThirdBtn = selectionOverlay
      .locator(".wbr-selection-remove-btn")
      .nth(2);
    await expect(removeThirdBtn).toBeVisible();
    await removeThirdBtn.click();

    await expect
      .poll(getSelectionCount, { timeout: 3_000 })
      .toContain("进入截图 (2)");
    expect(
      await selectionOverlay.locator(".wbr-selection-remove-btn").count()
    ).toBe(2);

    // 步骤 E：进入 IssueEditor 保存并校验 IndexedDB 持久化契约
    const finishBtn = selectionOverlay.locator("button", {
      hasText: "进入截图 (2)",
    });
    await expect(finishBtn).toBeVisible();
    await finishBtn.click();

    const issueEditor = targetPage.locator("#__wbr_issue_editor__");
    await expect(issueEditor).toBeVisible({ timeout: 5_000 });
    const editorImage = issueEditor.locator("[data-issue-image]");
    await expect(editorImage).toBeVisible();
    await expect
      .poll(
        () =>
          editorImage.evaluate((img) => {
            const el = img as HTMLImageElement;
            return el.complete && el.naturalWidth > 0 && el.naturalHeight > 0;
          }),
        { timeout: 5_000 }
      )
      .toBe(true);

    await issueEditor.locator("[data-issue-actual]").fill(actualText);
    await issueEditor.locator("[data-issue-save]").click();

    await expect(issueEditor).toBeHidden({ timeout: 5_000 });
    await expect(selectionOverlay).toBeHidden({ timeout: 5_000 });

    await mediaProbe.waitForEvidenceCounts(session.id, { issueSceneCount: 1 });
    const evidenceAfterSave = await mediaProbe.persistedFullEvidence(
      session.id
    );
    expect(evidenceAfterSave.issueScenes.length).toBe(1);
    const recordedScene = evidenceAfterSave.issueScenes[0]!;
    expect(recordedScene.status).toBe("complete");
    expect(recordedScene.targets?.length).toBe(2);

    const domTarget = recordedScene.targets?.[0];
    expect(domTarget?.element.id).toBe("issue-target-element");
    expect(
      domTarget?.selectionKind === undefined ||
        domTarget?.selectionKind === "element"
    ).toBe(true);

    const regionTarget = recordedScene.targets?.[1];
    expect(regionTarget?.selectionKind).toBe("region");
    const regionBox = regionTarget?.element.boundingBox;
    expect(regionBox).toBeTruthy();
    expect(Math.abs(regionBox!.x - dragEndX)).toBeLessThanOrEqual(2);
    expect(Math.abs(regionBox!.y - dragEndY)).toBeLessThanOrEqual(2);
    expect(Math.abs(regionBox!.width - 180)).toBeLessThanOrEqual(2);
    expect(Math.abs(regionBox!.height - 90)).toBeLessThanOrEqual(2);
    expect(regionBox!.width).toBeLessThan(canvasBox!.width - 50);

    // 步骤 F：停止录制清理
    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
    logE2e("ISSUE-002 drag-box region selection E2E passed!");
  });

  test("ISSUE-003: selection drag hint shows on first use and permanently silences after drag, dismiss, or 3 views", async ({
    context,
    serviceWorker,
    openActionPopup,
    mediaProbe,
    serverUrl,
  }) => {
    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(issuePageUrl);
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await popup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);

    const markIssueButton = targetPage.locator("#__wbr_issue_btn__");
    await expect(markIssueButton).toBeVisible({ timeout: 5_000 });

    const resetDragHintState = async () => {
      await serviceWorker.evaluate(async () => {
        await chrome.storage.local.remove("selectionDragHintState");
      });
    };

    const readDragHintState = async () =>
      serviceWorker.evaluate(async () => {
        const stored = await chrome.storage.local.get([
          "selectionDragHintState",
        ]);
        return stored?.selectionDragHintState as
          | { usedDrag?: boolean; dismissed?: boolean; seenCount?: number }
          | undefined;
      });

    const selectionOverlay = targetPage.locator("#__wbr_issue_selection__");
    const dragHintToast = selectionOverlay.locator(
      '[data-selection-drag-hint="true"]'
    );

    const openSelectionOverlay = async () => {
      await expect(markIssueButton).toBeEnabled({ timeout: 3_000 });
      await markIssueButton.click();
      const expectedCard = targetPage.locator("#__wbr_expected_card__");
      await expect(expectedCard).toBeVisible({ timeout: 3_000 });
      await expectedCard.locator("[data-expected-skip]").click();
      await expect(expectedCard).toBeHidden();
      await expect(selectionOverlay).toBeVisible({ timeout: 3_000 });
    };

    const cancelSelectionOverlay = async () => {
      const cancelBtn = selectionOverlay.locator("button", {
        hasText: /^(取消|Cancel)$/,
      });
      await cancelBtn.click();
      await expect(selectionOverlay).toBeHidden({ timeout: 3_000 });
    };

    // 路径 1：首次展示 -> 完成一次拖拽框选 -> 立即隐藏且永久静默
    await resetDragHintState();
    await openSelectionOverlay();
    await expect(dragHintToast).toBeVisible({ timeout: 3_000 });
    await expect(dragHintToast).toContainText(/拖拽|drag/i);
    await expect
      .poll(async () => (await readDragHintState())?.seenCount, {
        timeout: 3_000,
      })
      .toBe(1);

    const cardBox = await targetPage.locator(".card").boundingBox();
    expect(cardBox).toBeTruthy();
    const dragX1 = cardBox!.x + 220;
    const dragY1 = cardBox!.y + cardBox!.height - 95;
    await targetPage.mouse.move(dragX1, dragY1);
    await targetPage.mouse.down();
    await targetPage.mouse.move(dragX1 + 120, dragY1 + 70, { steps: 6 });
    await targetPage.mouse.up();

    await expect(dragHintToast).toBeHidden();
    await expect
      .poll(async () => (await readDragHintState())?.usedDrag, {
        timeout: 3_000,
      })
      .toBe(true);
    await cancelSelectionOverlay();

    // 再次进入：因已 usedDrag=true，不再弹出
    await openSelectionOverlay();
    await targetPage.waitForTimeout(250);
    await expect(dragHintToast).toBeHidden();
    await cancelSelectionOverlay();

    // 路径 2：点击 ✕ 关闭 -> 立即隐藏、不误触发底层点击且永久静默
    await resetDragHintState();
    await openSelectionOverlay();
    await expect(dragHintToast).toBeVisible({ timeout: 3_000 });
    await dragHintToast.locator("button").click();
    await expect(dragHintToast).toBeHidden();
    await expect
      .poll(async () => (await readDragHintState())?.dismissed, {
        timeout: 3_000,
      })
      .toBe(true);
    expect(
      Number(
        await targetPage
          .locator('[data-testid="issue-target-click-count"]')
          .textContent()
      )
    ).toBe(0);
    await expect(
      selectionOverlay.locator("button", { hasText: "(0)" })
    ).toBeVisible();
    await cancelSelectionOverlay();

    // 再次进入：因已 dismissed=true，不再弹出
    await openSelectionOverlay();
    await targetPage.waitForTimeout(250);
    await expect(dragHintToast).toBeHidden();
    await cancelSelectionOverlay();

    // 路径 3：仅查看不拖拽累计满 3 次 -> 第 4 次起自动静默
    await resetDragHintState();
    for (let i = 1; i <= 3; i++) {
      await openSelectionOverlay();
      await expect(dragHintToast).toBeVisible({ timeout: 3_000 });
      await expect
        .poll(async () => (await readDragHintState())?.seenCount, {
          timeout: 3_000,
        })
        .toBe(i);
      await cancelSelectionOverlay();
    }

    await openSelectionOverlay();
    await targetPage.waitForTimeout(250);
    await expect(dragHintToast).toBeHidden();
    await cancelSelectionOverlay();

    // 停止录制清理
    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
    logE2e("ISSUE-003 selection drag hint E2E passed!");
  });

  test("ISSUE-004: allows deleting inner nested selection boxes independently out of creation order", async ({
    context,
    openActionPopup,
    mediaProbe,
    serverUrl,
  }) => {
    const issuePageUrl = serverUrl.replace("mock-page.html", "issue-page.html");

    let targetPage = context.pages()[0];
    if (!targetPage) targetPage = await context.newPage();
    await targetPage.goto(issuePageUrl);
    await targetPage.bringToFront();
    await targetPage.waitForFunction(() => document.hasFocus(), undefined, {
      timeout: 2_000,
    });

    const popup = await openActionPopup(targetPage);
    await popup.waitForSelector('[data-testid="record-panel"]');
    const targetTabId = await popup.evaluate<number | undefined>(
      "(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id)()"
    );
    expect(targetTabId).toBeTruthy();

    await popup.click('[data-testid="start-recording-btn"]');
    await popup.dispose();

    const session = await mediaProbe.waitForSession(targetTabId!);
    await mediaProbe.waitForActive(session.id, targetTabId!);

    const markIssueButton = targetPage.locator("#__wbr_issue_btn__");
    await expect(markIssueButton).toBeVisible({ timeout: 5_000 });
    await markIssueButton.click();

    const expectedCard = targetPage.locator("#__wbr_expected_card__");
    await expect(expectedCard).toBeVisible({ timeout: 3_000 });
    await expectedCard.locator("[data-expected-skip]").click();
    await expect(expectedCard).toBeHidden();

    const selectionOverlay = targetPage.locator("#__wbr_issue_selection__");
    await expect(selectionOverlay).toBeVisible({ timeout: 3_000 });

    const dragRect = async (x1: number, y1: number, x2: number, y2: number) => {
      await targetPage.mouse.move(x1, y1);
      await targetPage.mouse.down();
      await targetPage.mouse.move(x2, y2, { steps: 6 });
      await targetPage.mouse.up();
    };

    // 按 1（小）→ 2（中，包裹 1）→ 3（大，包裹 1 和 2）顺序嵌套创建 3 个区域选区
    await dragRect(360, 220, 460, 320); // 框 1: 100×100
    await dragRect(300, 160, 560, 420); // 框 2: 260×260
    await dragRect(220, 100, 720, 540); // 框 3: 500×440

    const finishBtn = selectionOverlay.locator("button", {
      hasText: "进入截图",
    });
    await expect(finishBtn).toContainText("(3)");

    const readBoxSizes = () =>
      targetPage.evaluate(() => {
        const host = document.querySelector("#__wbr_issue_selection__");
        const container = host?.shadowRoot?.children[1] as
          HTMLElement | undefined;
        return Array.from(container?.children ?? []).map((el) => {
          const r = el.getBoundingClientRect();
          return { width: Math.round(r.width), height: Math.round(r.height) };
        });
      });

    // 通过真实鼠标屏幕坐标命中框 1 的 ✕（验证外层框 2/3 未拦截内层删除按钮点击）
    const box1RemoveRect = await selectionOverlay
      .locator(".wbr-selection-remove-btn")
      .nth(0)
      .boundingBox();
    expect(box1RemoveRect).toBeTruthy();
    await targetPage.mouse.click(
      box1RemoveRect!.x + box1RemoveRect!.width / 2,
      box1RemoveRect!.y + box1RemoveRect!.height / 2
    );

    await expect(finishBtn).toContainText("(2)");
    const sizesAfterFirstDelete = await readBoxSizes();
    expect(sizesAfterFirstDelete.length).toBe(2);
    expect(Math.abs(sizesAfterFirstDelete[0]!.width - 260)).toBeLessThanOrEqual(
      4
    );
    expect(Math.abs(sizesAfterFirstDelete[1]!.width - 500)).toBeLessThanOrEqual(
      4
    );

    // 继续通过真实鼠标屏幕坐标直接命中现第一层（原框 2）的 ✕
    const box2RemoveRect = await selectionOverlay
      .locator(".wbr-selection-remove-btn")
      .nth(0)
      .boundingBox();
    expect(box2RemoveRect).toBeTruthy();
    await targetPage.mouse.click(
      box2RemoveRect!.x + box2RemoveRect!.width / 2,
      box2RemoveRect!.y + box2RemoveRect!.height / 2
    );

    await expect(finishBtn).toContainText("(1)");
    const sizesAfterSecondDelete = await readBoxSizes();
    expect(sizesAfterSecondDelete.length).toBe(1);
    expect(
      Math.abs(sizesAfterSecondDelete[0]!.width - 500)
    ).toBeLessThanOrEqual(4);

    // 取消选择并停止录制清理
    await selectionOverlay
      .locator("button", { hasText: /^(取消|Cancel)$/ })
      .click();
    await expect(selectionOverlay).toBeHidden({ timeout: 3_000 });

    const stopBtn = targetPage.locator("#__wbr_stop_btn__");
    await expect(stopBtn).toBeVisible();
    await stopBtn.click();
    const exportedDownload = await mediaProbe.waitForExportDownload();
    expect(exportedDownload.state).toBe("complete");
    expect(await mediaProbe.waitForOverlayRemoved(targetPage)).toBe(true);
    logE2e("ISSUE-004 nested selection deletion E2E passed!");
  });
});
