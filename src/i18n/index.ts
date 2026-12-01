import path from "node:path";
import i18next from "i18next";
import FsBackend from "i18next-fs-backend";
import { handle } from "i18next-http-middleware";

const localesDir = path.resolve(import.meta.dirname, "../../locales");

await i18next
  .use(FsBackend)
  .init({
    lng: "ar",
    fallbackLng: "ar",
    supportedLngs: ["ar"],
    preload: ["ar"],
    ns: ["translation"],
    defaultNS: "translation",
    backend: { loadPath: path.join(localesDir, "{{lng}}/{{ns}}.json") },
  });

export const i18nMiddleware = handle(i18next);
