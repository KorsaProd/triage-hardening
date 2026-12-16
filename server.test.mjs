import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "./server.mjs";

// Запускает приложение на случайном порту и возвращает базовый URL.
async function startServer() {
  const server = createApp();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return { server, base: `http://127.0.0.1:${port}` };
}

async function post(base, body) {
  const response = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("некорректный ввод возвращает HTTP 400 invalid_input", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());

  for (const body of [
    { text: "" },
    { text: "   " },
    {},
    { text: 42 },
    { text: null },
  ]) {
    const { status, body: payload } = await post(base, body);
    assert.equal(status, 400);
    assert.equal(payload.status, "invalid_input");
  }

  // Битый JSON.
  const { status, body: payload } = await post(base, "{ not json");
  assert.equal(status, 400);
  assert.equal(payload.status, "invalid_input");
});

test("корректный ответ модели возвращает ready с темой и черновиком", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());

  const { status, body } = await post(base, { text: "Где моя доставка?" });
  assert.equal(status, 200);
  assert.equal(body.status, "ready");
  assert.equal(body.topic, "delivery");
  assert.ok(typeof body.draft === "string" && body.draft.trim() !== "");
});

test("при сбое модели возвращается manual_review и черновик очищается", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());

  // Сценарии сбоя имитатора: [timeout], [error], [bad-json], [bad-topic], [empty-draft].
  for (const text of [
    "[timeout] долго",
    "[error] сбой",
    "[bad-json] ответ",
    "[bad-topic] возврат",
    "[empty-draft] пустой черновик",
  ]) {
    const { status, body } = await post(base, { text });
    assert.equal(status, 200, `ожидаем HTTP 200 для "${text}"`);
    assert.deepEqual(body, { status: "manual_review", topic: null, draft: null });
  }
});

test("таймаут модели не превышает лимит и возвращает manual_review", async (t) => {
  const { server, base } = await startServer();
  t.after(() => server.close());

  const started = Date.now();
  const { status, body } = await post(base, { text: "[timeout] медленно" });
  const elapsed = Date.now() - started;

  assert.equal(status, 200);
  assert.deepEqual(body, { status: "manual_review", topic: null, draft: null });
  // Лимит ожидания модели — 300 мс; запрос должен вернуться быстро.
  assert.ok(elapsed < 1200, `запрос занял ${elapsed} мс, имитатор ждал бы 1200 мс`);
});