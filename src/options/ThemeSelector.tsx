import type { ThemeId } from "../shared/theme";
import { t } from "../shared/i18n";

export interface ThemeSelectorProps {
  theme: ThemeId;
  syncReportTheme: boolean;
  onSelectTheme: (theme: ThemeId) => void;
  onToggleSyncReportTheme: (enabled: boolean) => void;
}

interface ThemeCardOption {
  id: ThemeId;
  thumbClass: string;
  nameKey: string;
  badgeKey: string;
  descKey: string;
}

const THEME_OPTIONS: ThemeCardOption[] = [
  {
    id: "classic",
    thumbClass: "thumb-classic",
    nameKey: "themeClassicName",
    badgeKey: "themeClassicBadge",
    descKey: "themeClassicDesc",
  },
  {
    id: "sunset",
    thumbClass: "thumb-sunset",
    nameKey: "themeSunsetName",
    badgeKey: "themeSunsetBadge",
    descKey: "themeSunsetDesc",
  },
  {
    id: "neko",
    thumbClass: "thumb-neko",
    nameKey: "themeNekoName",
    badgeKey: "themeNekoBadge",
    descKey: "themeNekoDesc",
  },
];

/**
 * Options 设置页独立皮肤选择器组件（经典瓷白 / 落日柔雾 / 猫猫手账 + 离线报告同步开关）
 */
export function ThemeSelector({
  theme,
  syncReportTheme,
  onSelectTheme,
  onToggleSyncReportTheme,
}: ThemeSelectorProps) {
  return (
    <div className="theme-selector-block" data-testid="theme-selector-block">
      <div className="theme-selector-header">
        <div className="setting-info">
          <span className="setting-label">{t("settingTheme")}</span>
          <span className="setting-desc">{t("settingThemeDesc")}</span>
        </div>
      </div>

      <div
        className="theme-cards-grid"
        role="group"
        aria-label={t("settingTheme")}
      >
        {THEME_OPTIONS.map((opt) => {
          const isSelected = theme === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              className={`theme-card ${isSelected ? "selected" : ""}`}
              aria-pressed={isSelected}
              data-testid={`theme-card-${opt.id}`}
              onClick={() => onSelectTheme(opt.id)}
            >
              <div
                className={`theme-preview-thumb ${opt.thumbClass}`}
                aria-hidden="true"
              >
                <div className="thumb-mini-bar">
                  <span className="thumb-bar-line" />
                  <span className="thumb-bar-dot" />
                </div>
                <div className="thumb-mini-card">
                  <span className="thumb-card-line" />
                  <span className="thumb-btn" />
                </div>
              </div>

              <div className="theme-card-title">
                <span>{t(opt.nameKey)}</span>
                <span className="theme-card-badge">{t(opt.badgeKey)}</span>
              </div>

              <div className="theme-card-desc">{t(opt.descKey)}</div>
            </button>
          );
        })}
      </div>

      <div className="setting-row theme-sync-row">
        <div className="setting-info">
          <span className="setting-label">{t("settingSyncReportTheme")}</span>
          <span className="setting-desc">
            {t("settingSyncReportThemeDesc")}
          </span>
        </div>
        <div className="setting-control">
          <label className="switch">
            <input
              type="checkbox"
              data-testid="sync-report-theme-switch"
              checked={syncReportTheme}
              onChange={(e) => onToggleSyncReportTheme(e.currentTarget.checked)}
            />
            <span className="slider"></span>
          </label>
        </div>
      </div>
    </div>
  );
}
