import assert from "node:assert/strict";
import test from "node:test";
import { readText } from "./helpers.mjs";

const EXPECTED_AREAS = [
	"武侯",
	"高新",
	"锦江",
	"青羊",
	"金牛",
	"成华",
	"双流",
	"温江",
	"郫都",
	"新都",
	"龙泉驿",
	"天府新区",
	"新津",
	"都江堰",
	"彭州",
	"崇州",
	"简阳",
	"金堂",
	"大邑",
	"蒲江",
	"邛崃",
];

test("contact page exposes the grouped Chengdu service area and free measurement CTA", () => {
	const contact = readText("src/pages/contact.astro");
	const start = contact.indexOf("const localServiceAreaGroups = [");
	const end = contact.indexOf("];", start);
	assert.ok(start > -1 && end > start);

	const groupBlock = contact.slice(start, end);
	const actualAreas = [...groupBlock.matchAll(/areas:\s*\[([^\]]*)\]/g)].flatMap((match) =>
		match[1]
			.split(",")
			.map((value) => value.trim().replace(/^"|"$/g, ""))
			.filter(Boolean),
	);

	assert.deepEqual(actualAreas, EXPECTED_AREAS);
	assert.match(groupBlock, /核心城区/);
	assert.match(groupBlock, /近郊与新区/);
	assert.match(groupBlock, /周边市县/);
	assert.match(contact, /contact\.serviceAreaTitle/);
	assert.match(contact, /contact\.serviceAreaBody/);
	assert.match(contact, /contact\.serviceAreaCta/);
	assert.match(contact, /data-inquiry-open/);
	assert.ok(
		contact.indexOf('<section class="contact-service-area"') >
			contact.indexOf('<section class="contact-map-section"'),
		"service-area section should follow the map section at the bottom of the contact page",
	);
});
