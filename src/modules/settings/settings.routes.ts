import { Router } from "express";
import { sendSuccess } from "../../lib/response.js";
import { getPublicSettings } from "./settings.service.js";

export const settingsRouter = Router();

settingsRouter.get("/public", async (req, res) => {
  sendSuccess(res, await getPublicSettings(), { message: req.t("messages.success") });
});
