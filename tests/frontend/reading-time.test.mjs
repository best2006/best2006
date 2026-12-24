import assert from "node:assert/strict";
import test from "node:test";
import { estimateReadingMinutes } from "../../src/lib/content/reading-time.ts";

test("reading-time estimate uses Portable Text content only and stays at least one minute", () => {
	assert.equal(estimateReadingMinutes([]), 1);
	assert.equal(estimateReadingMinutes("ignored root string"), 1);

	const blocks = [
		{
			_type: "block",
			style: "normal",
			children: [
				{ _type: "span", text: "这是一段用于测试阅读时长估算的中文正文。" },
				{ _type: "span", text: "English words are counted separately." },
			],
		},
		{
			_type: "figure",
			alt: "alt text should not be counted",
			caption: "图表说明",
		},
	];
	const estimate = estimateReadingMinutes(blocks);
	assert.ok(Number.isInteger(estimate));
	assert.equal(estimate, 1);

	const longText = "知识".repeat(2000);
	const longer = estimateReadingMinutes([
		{ _type: "block", children: [{ _type: "span", text: longText }] },
	]);
	assert.ok(longer >= 13, `expected a multi-minute estimate, got ${longer}`);
});
