export interface RuleSourceInfo {
  selectorText: string;
  url?: string;
  startLine?: number;
  startColumn?: number;
}

export async function isTabAlreadyAttached(tabId: number): Promise<boolean> {
  try {
    if (
      typeof chrome === "undefined" ||
      !chrome.debugger ||
      !chrome.debugger.getTargets
    ) {
      return false;
    }
    const targets = await chrome.debugger.getTargets();
    const target = targets.find((t) => t.tabId === tabId);
    return Boolean(target?.attached);
  } catch {
    return false;
  }
}

const MAX_CDP_STYLE_SELECTORS = 40;
const CDP_STYLE_QUERY_CONCURRENCY = 8;

export async function fetchStyleSourceInfoWithCDP(
  tabId: number,
  selectors: string[] = []
): Promise<RuleSourceInfo[]> {
  const uniqueSelectors = Array.from(
    new Set(selectors.map((s) => s.trim()).filter(Boolean))
  ).slice(0, MAX_CDP_STYLE_SELECTORS);
  if (!uniqueSelectors.length) return [];
  const sources: RuleSourceInfo[] = [];
  const alreadyAttached = await isTabAlreadyAttached(tabId);
  if (alreadyAttached) {
    // 已有外部调试客户端（如 Chrome DevTools）附着时直接降级，避免无权限发送命令
    return [];
  }

  let attachedByUs = false;
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
    attachedByUs = true;
    await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
    await chrome.debugger.sendCommand({ tabId }, "CSS.enable");

    // 获取根节点
    const docRes = (await chrome.debugger.sendCommand(
      { tabId },
      "DOM.getDocument",
      {}
    )) as {
      root: { nodeId: number };
    };
    const rootNodeId = docRes?.root?.nodeId;

    if (rootNodeId) {
      let nextIndex = 0;
      const results: RuleSourceInfo[][] = new Array(uniqueSelectors.length);
      const workerCount = Math.min(
        CDP_STYLE_QUERY_CONCURRENCY,
        uniqueSelectors.length
      );
      const queryOne = async (sel: string): Promise<RuleSourceInfo[]> => {
        try {
          const queryRes = (await chrome.debugger.sendCommand(
            { tabId },
            "DOM.querySelector",
            {
              nodeId: rootNodeId,
              selector: sel,
            }
          )) as { nodeId: number };

          if (!queryRes?.nodeId) return [];

          const stylesRes = (await chrome.debugger.sendCommand(
            { tabId },
            "CSS.getMatchedStylesForNode",
            { nodeId: queryRes.nodeId }
          )) as {
            matchedCSSRules?: Array<{
              rule: {
                selectorList: { text: string };
                styleSheetId?: string;
                origin?: string;
                range?: { startLine: number; startColumn: number };
              };
            }>;
          };

          const matchedList: RuleSourceInfo[] = [];
          if (stylesRes?.matchedCSSRules) {
            for (const matched of stylesRes.matchedCSSRules) {
              const rule = matched.rule;
              if (rule.range) {
                matchedList.push({
                  selectorText: rule.selectorList?.text || sel,
                  startLine: rule.range.startLine,
                  startColumn: rule.range.startColumn,
                });
              }
            }
          }
          return matchedList;
        } catch {
          return [];
        }
      };

      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            const idx = nextIndex++;
            if (idx >= uniqueSelectors.length) break;
            results[idx] = await queryOne(uniqueSelectors[idx]);
          }
        })
      );
      for (const resList of results) {
        if (resList?.length) sources.push(...resList);
      }
    }
  } catch {
    // CDP attach 失败或发生冲突时做静默降级处理，不抛出异常
  } finally {
    if (attachedByUs) {
      try {
        await chrome.debugger.detach({ tabId });
      } catch {
        // 忽略 detach 异常
      }
    }
  }

  return sources;
}
