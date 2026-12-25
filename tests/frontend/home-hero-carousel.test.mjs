import assert from "node:assert/strict";
import test from "node:test";
import { readJson, readText } from "./helpers.mjs";
import { renderAstroComponent } from "./astro-semantics.mjs";

const sampleSlide = {
	id: "carousel-test",
	kind: "case",
	title: "测试轮播",
	excerpt: "测试说明",
	href: "/cases/test/",
	image: { src: "/images/best2006/office-building-rooftop-signage-night.jpg", alt: "测试图片", width: 1200, height: 900 },
};

test("homepage hero supports a curated five-slide CMS carousel with the blueprint fallback", () => {
	const hero = readText("src/components/commercial/HomeHero.astro");
	const loader = readText("src/lib/content/home-hero-slides.ts");
	const index = readText("src/pages/index.astro");
	const sections = readText("src/components/commercial/home/HomeSections.astro");

	assert.match(hero, /data-hero-carousel/);
	assert.match(hero, /data-hero-slide/);
	assert.match(hero, /data-hero-prev/);
	assert.match(hero, /data-hero-next/);
	assert.match(hero, /data-hero-toggle/);
	assert.match(hero, /aria-roledescription="carousel"/);
	assert.match(hero, /heroSlides\.length > 0/);
	assert.match(hero, /precision-hero__visual--blueprint/);
	assert.match(hero, /slides\.length < 2/);
	assert.match(hero, /prefers-reduced-motion: reduce/);

	assert.match(loader, /HOME_HERO_SLIDE_LIMIT = 5/);
	assert.match(loader, /getEmDashCollection\("home_hero_slides"/);
	assert.match(loader, /loadPublicCenterEntry\(/);
	assert.match(loader, /publicEntryPath\(/);
	assert.match(loader, /lookup\.status !== "ready"/);
	assert.match(loader, /selectProductCover\(linkedData\)/);
	assert.match(sections, /slides=\{heroSlides\}/);
	assert.match(index, /await loadHomeHeroSlides\(locale\)/);
	assert.match(index, /heroSlides=\{heroSlides\.items\}/);
});

test("hero renders the blueprint with zero slides, a static image with one, and controls only with multiple slides", async () => {
	const baseProps = { locale: "zh-cn", centers: [{ href: "/products/", title: "产品中心" }] };
	const fallback = await renderAstroComponent("src/components/commercial/HomeHero.astro", {
		...baseProps,
		slides: [],
	});
	assert.match(fallback, /precision-hero__blueprint/);
	assert.doesNotMatch(fallback, /data-hero-carousel/);

	const single = await renderAstroComponent("src/components/commercial/HomeHero.astro", {
		...baseProps,
		slides: [sampleSlide],
	});
	assert.match(single, /data-hero-carousel/);
	assert.doesNotMatch(single, /data-hero-prev|data-hero-next|data-hero-toggle|data-hero-dot/);
	assert.doesNotMatch(single, /precision-hero__blueprint/);

	const multiple = await renderAstroComponent("src/components/commercial/HomeHero.astro", {
		...baseProps,
		slides: [sampleSlide, { ...sampleSlide, id: "carousel-test-2", title: "第二条" }],
	});
	assert.match(multiple, /data-hero-prev/);
	assert.match(multiple, /data-hero-next/);
	assert.match(multiple, /data-hero-toggle/);
	assert.equal((multiple.match(/data-hero-dot/g) ?? []).length, 2);
});

test("site-admin seed defines the homepage carousel schema and five starter slides linked to real content", () => {
	const seed = readJson("seed/site-admin.seed.json");
	const source = readJson("seed/cms-sample-content.seed.json");
	const collection = seed.collections.find((entry) => entry.slug === "home_hero_slides");

	assert.ok(collection, "home_hero_slides collection is missing");
	assert.equal(collection.group, "首页内容");
	assert.equal(collection.routable, false);
	assert.ok(collection.fields.some((field) => field.slug === "source_type" && field.type === "select"));
	assert.ok(collection.fields.some((field) => field.slug === "source_ref" && field.type === "string"));
	assert.ok(collection.fields.some((field) => field.slug === "image" && field.type === "image"));

	const collectionByType = {
		工程案例: "cases",
		产品中心: "products",
		解决方案: "solutions",
		知识中心: "knowledge",
	};
	const slides = seed.content.home_hero_slides;
	assert.equal(slides.length, 5);
	for (const slide of slides) {
		assert.equal(slide.status, "published");
		const targetCollection = collectionByType[slide.data.source_type];
		assert.ok(targetCollection, `unknown source type: ${slide.data.source_type}`);
		assert.ok(
			source.content[targetCollection].some((entry) => entry.slug === slide.data.source_ref),
			`missing linked content: ${slide.data.source_ref}`,
		);
	}
});
