import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));

// Допустимые темы и лимит ожидания модели (в мс).
const VALID_TOPICS = new Set(["delivery", "pricing", "other"]);
const MODEL_TIMEOUT_MS = 300;

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

// Ответ при сбое модели: HTTP 200, тему/черновик сбрасываем в null.
function manualReview(response) {
  return json(response, 200, { status: "manual_review", topic: null, draft: null });
}

// Читает и разбирает тело запроса. При битом JSON бросает ошибку.
async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function handleTriage(request, response) {
  // 1. Валидация ввода: непустая строка. Иначе — HTTP 400.
  let body;
  try {
    body = await readJsonBody(request);
  } catch {
    return json(response, 400, { status: "invalid_input" });
  }
  const text = body?.text;
  if (typeof text !== "string" || text.trim() === "") {
    return json(response, 400, { status: "invalid_input" });
  }

  // 2. Зовём модель с жёстким таймаутом. Таймаут/ошибка модели — manual_review.
  let raw;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);
    try {
      raw = await classify(text, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return manualReview(response);
  }

  // 3. Разбор и проверка ответа модели. Некорректный ответ — manual_review.
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return manualReview(response);
  }
  const { topic, draft } = parsed ?? {};
  if (!VALID_TOPICS.has(topic) || typeof draft !== "string" || draft.trim() === "") {
    return manualReview(response);
  }

  return json(response, 200, { status: "ready", topic, draft });
}

export function createApp() {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  createApp().listen(Number(process.env.PORT || 3000), "127.0.0.1");
}
