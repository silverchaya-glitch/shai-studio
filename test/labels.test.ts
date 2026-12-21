import assert from "node:assert/strict";
import test from "node:test";
import { cleanLabel, cleanText } from "../server/labels.ts";

test("cleanText removes only invisible characters", () => {
  assert.equal(cleanText("\u200Fשלום\u200E עולם\u200B"), "שלום עולם");
  assert.equal(cleanText("\uFEFFסצנה ★ 1"), "סצנה ★ 1");
  assert.equal(cleanText("ab\u202Ac\u2066d"), "abcd");
  assert.equal(cleanText("שורה\nשנייה"), "שורה שנייה");
});

test("cleanText keeps emoji, including joined sequences", () => {
  assert.equal(cleanText("🎬 סרט ❤️"), "🎬 סרט ❤️");
  assert.equal(cleanText("👨\u200D👩\u200D👧"), "👨\u200D👩\u200D👧");
  assert.equal(cleanText("א\u200Dב"), "אב");
});

test("cleanLabel trims, collapses and limits length", () => {
  assert.equal(cleanLabel("  סצנה   א  "), "סצנה א");
  assert.equal(cleanLabel("x".repeat(80)).length, 50);
  assert.equal(cleanLabel("\u200F\u200E"), "");
});

test("hidden tag characters are stripped, flag sequences and emoji are not cut", () => {
  assert.equal(cleanText("שלום\u{E0049}\u{E0067}"), "שלום");
  assert.equal(cleanText("🏴\u{E0067}\u{E0062}\u{E007F}"), "🏴\u{E0067}\u{E0062}\u{E007F}");
  assert.equal([...cleanLabel("x".repeat(49) + "😀😀")].length, 50);
  assert.equal(cleanLabel("x".repeat(49) + "😀😀").endsWith("😀"), true);
});
