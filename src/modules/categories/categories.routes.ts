import { Router } from "express";
import { asc } from "drizzle-orm";
import { SERVICE_PLACEHOLDER_URL } from "../../config/placeholders.js";
import { db } from "../../db/client.js";
import { categories } from "../../db/schema.js";
import { sendSuccess } from "../../lib/response.js";

export const categoriesRouter = Router();

categoriesRouter.get("/", async (req, res) => {
  const rows = await db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.id));
  sendSuccess(
    res,
    rows.map((c) => ({ ...c, imageUrl: c.imageUrl ?? SERVICE_PLACEHOLDER_URL })),
    { message: req.t("messages.success") },
  );
});
