// The one look shared by every sign-in page, and the lockup that carries an
// app's logo and title. Cognito's managed login takes only these settings and
// images; its wording and font are fixed.
import { favicon, lockup, svg } from "./lockup.mjs";

/** Colors and corners from Aprovan Workspace. */
export const THEME = {
  ink: "18181b",
  inkHover: "3f3f46",
  body: "3f3f46",
  muted: "71717a",
  faint: "8e8e97",
  line: "e7e7e9",
  field: "d4d4d8",
  control: "a1a1aa",
  soft: "f4f4f5",
  pressed: "e9e9ec",
  page: "fafafa",
  card: "ffffff",
  focus: "2563eb",
  link: "2563eb",
  linkHover: "1d4ed8",
  bad: "be123c",
  badSoft: "fff1f2",
  good: "15803d",
  goodSoft: "f0fdf4",
  warn: "a16207",
  warnSoft: "fefce8",
  radius: 8,
  cardRadius: 12,
};

const c = (hex) => `${hex}ff`;
const light = (lightMode) => ({ lightMode });

/**
 * Cognito's settings document, which replaces whatever a style held before.
 * Sign-in methods and their order stay at Cognito's defaults.
 */
export function settings(t = THEME) {
  const filled = (bg) => ({ backgroundColor: c(bg), textColor: c(t.card) });
  const outlined = (bg, border = t.field) => ({
    backgroundColor: c(bg),
    borderColor: c(border),
    textColor: c(t.ink),
  });
  const quiet = light({ defaults: outlined(t.card), hover: outlined(t.soft), active: outlined(t.pressed) });
  const status = (color, bg) => ({ backgroundColor: c(bg), borderColor: c(color), indicatorColor: c(color) });
  const off = { enabled: false };
  return {
    categories: {
      // Every app behind these pages is light only.
      global: { colorSchemeMode: "LIGHT", spacingDensity: "REGULAR", pageHeader: off, pageFooter: off },
      form: { displayGraphics: true, location: { horizontal: "CENTER", vertical: "CENTER" } },
    },
    components: {
      pageBackground: { image: off, ...light({ color: c(t.page) }) },
      form: {
        borderRadius: t.cardRadius,
        backgroundImage: off,
        logo: { enabled: true, location: "CENTER", position: "TOP", formInclusion: "OUT" },
        ...light({ backgroundColor: c(t.card), borderColor: c(t.line) }),
      },
      favicon: { enabledTypes: ["SVG"] },
      pageText: light({ headingColor: c(t.ink), bodyColor: c(t.body), descriptionColor: c(t.muted) }),
      primaryButton: light({
        defaults: filled(t.ink),
        hover: filled(t.inkHover),
        active: filled(t.inkHover),
        disabled: { backgroundColor: c(t.soft), borderColor: c(t.line) },
      }),
      secondaryButton: quiet,
      idpButton: { standard: quiet },
      alert: { borderRadius: t.radius, ...light({ error: { backgroundColor: c(t.badSoft), borderColor: c(t.bad) } }) },
    },
    componentClasses: {
      buttons: { borderRadius: t.radius },
      idpButtons: { icons: { enabled: true } },
      input: {
        borderRadius: t.radius,
        ...light({ defaults: { backgroundColor: c(t.card), borderColor: c(t.field) }, placeholderColor: c(t.faint) }),
      },
      inputLabel: light({ textColor: c(t.ink) }),
      inputDescription: light({ textColor: c(t.muted) }),
      focusState: light({ borderColor: c(t.focus) }),
      link: light({ defaults: { textColor: c(t.link) }, hover: { textColor: c(t.linkHover) } }),
      divider: light({ borderColor: c(t.line) }),
      optionControls: light({
        defaults: { backgroundColor: c(t.card), borderColor: c(t.control) },
        selected: { backgroundColor: c(t.ink), foregroundColor: c(t.card) },
      }),
      dropDown: {
        borderRadius: t.radius,
        ...light({
          defaults: { itemBackgroundColor: c(t.card) },
          hover: { itemBackgroundColor: c(t.soft), itemBorderColor: c(t.soft), itemTextColor: c(t.ink) },
          match: { itemBackgroundColor: c(t.soft), itemTextColor: c(t.ink) },
        }),
      },
      statusIndicator: light({
        success: status(t.good, t.goodSoft),
        warning: status(t.warn, t.warnSoft),
        error: status(t.bad, t.badSoft),
        pending: { indicatorColor: c(t.control) },
      }),
    },
  };
}

// Line icons on a 24-unit grid.
const ICONS = {
  EMAIL_GRAPHIC: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3.5 7.5 12 13l8.5-5.5"/>',
  AUTH_APP_GRAPHIC:
    '<path d="M12 3 5 5.8v5.4c0 4.6 2.9 8.2 7 9.8 4.1-1.6 7-5.2 7-9.8V5.8z"/><path d="m9 12 2.2 2.2L15.2 10"/>',
  PASSWORD_GRAPHIC: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5M12 14.5v2"/>',
  SMS_GRAPHIC: '<path d="M6 4.5h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7L6.5 21v-3.5H6a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3z"/>',
  PASSKEY_GRAPHIC: '<circle cx="12" cy="8.5" r="4"/><path d="M4.5 20.5c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5"/>',
};

/** The pictures above the code and password prompts. */
const graphics = (t = THEME) =>
  Object.fromEntries(
    Object.entries(ICONS).map(([category, icon]) => [
      category,
      svg(
        56,
        56,
        `<rect x=".5" y=".5" width="55" height="55" rx="${t.cardRadius}" fill="#${t.page}" stroke="#${t.line}"/>` +
          `<g transform="translate(15 15) scale(1.08)" fill="none" stroke="#${t.ink}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${icon}</g>`,
      ),
    ]),
  );

const asset = (Category, text) => ({
  Category,
  ColorMode: "LIGHT",
  Extension: "SVG",
  Bytes: Buffer.from(text).toString("base64"),
});

/** The image slots this style fills. */
export const CATEGORIES = ["FORM_LOGO", "FAVICON_SVG", ...Object.keys(ICONS)];

/** Everything one app's sign-in page needs. `logo` and `icon` are SVG text. */
export function branding({ title, logo, icon = logo }, t = THEME) {
  const images = { FORM_LOGO: lockup(title, logo, t), FAVICON_SVG: favicon(icon), ...graphics(t) };
  return { Settings: settings(t), Assets: Object.entries(images).map(([k, v]) => asset(k, v)) };
}
