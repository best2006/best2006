/**
 * Minimal deterministic Markdown helpers for the 06-内容 source pack.
 * The importer never executes Markdown or HTML; it only extracts plain text
 * and emits Portable Text block objects (no inline formatting is present in
 * the public body sections of the source pack).
 */

export function normalizeText(text) {
	return String(text ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

export function cleanScalar(value) {
	let result = String(value ?? "").trim();
	if (result.startsWith("- ")) result = result.slice(2).trim();
	result = result.replace(/^`+|`+$/g, "").trim();
	return result;
}

/** Parse a Markdown document into H1, preamble and H2 sections. */
export function parseMarkdownDocument(rawText) {
	const text = normalizeText(rawText);
	const lines = text.split("\n");
	let title = "";
	const preamble = [];
	const sections = [];
	let current = null;
	let sawH1 = false;

	for (const line of lines) {
		const h1 = line.match(/^#\s+(.+?)\s*$/);
		if (h1 && !sawH1) {
			title = h1[1].trim();
			sawH1 = true;
			continue;
		}
		const h2 = line.match(/^##\s+(.+?)\s*$/);
		if (h2) {
			current = { heading: h2[1].trim(), lines: [] };
			sections.push(current);
			continue;
		}
		if (current) current.lines.push(line);
		else preamble.push(line);
	}

	return { title, preamble, sections };
}

export function findSection(doc, matcher) {
	if (typeof matcher === "function") return doc.sections.find((section) => matcher(section.heading));
	if (matcher instanceof RegExp) return doc.sections.find((section) => matcher.test(section.heading));
	return doc.sections.find((section) => section.heading === matcher);
}

/** Parse `- 标签：值` bullets into a flat key/value map. */
export function parseLabeledBullets(lines) {
	const values = {};
	for (const rawLine of lines) {
		const line = rawLine.trim();
		const match = line.match(/^[-*]\s*([^：:]+?)\s*[：:]\s*(.*)$/);
		if (!match) continue;
		const key = match[1].trim();
		if (!(key in values)) values[key] = cleanScalar(match[2]);
	}
	return values;
}

export function firstParagraph(lines) {
	const paragraphs = [];
	let buffer = [];
	const flush = () => {
		if (buffer.length > 0) {
			paragraphs.push(buffer.join(" ").trim());
			buffer = [];
		}
	};
	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) {
			flush();
			continue;
		}
		if (/^(#{3,6}\s+|[-*]\s+|\d+[.)]\s+|>\s*)/.test(line)) {
			flush();
			continue;
		}
		buffer.push(line);
	}
	flush();
	return paragraphs[0] ?? "";
}

export function extractSeo(rawText) {
	const text = normalizeText(rawText);
	const seoTitle = cleanScalar(
		(text.match(/^\s*(?:[-*]\s*)?SEO\s*标题\s*[：:]\s*(.+)$/m) ?? [])[1] ?? "",
	);
	const metaDescription = cleanScalar(
		(text.match(/^\s*(?:[-*]\s*)?Meta\s*Description\s*[：:]\s*(.+)$/im) ?? [])[1] ?? "",
	);
	let sourceSlug = "";
	const slugLine = text.match(/^\s*(?:[-*]\s*)?(?:建议\s*)?URL\s*Slug\s*[：:]\s*(.+)$/im);
	if (slugLine) {
		sourceSlug = cleanScalar(slugLine[1]);
	}
	return { seoTitle, metaDescription, sourceSlug };
}

export function extractKeywords(rawText) {
	const text = normalizeText(rawText);
	const main = cleanScalar(
		(text.match(/^\s*(?:[-*]\s*)?主关键词\s*[：:]\s*(.+)$/m) ?? [])[1] ?? "",
	);
	const aux = cleanScalar(
		(text.match(/^\s*(?:[-*]\s*)?辅助关键词\s*[：:]\s*(.+)$/m) ?? [])[1] ?? "",
	);
	const keywords = cleanScalar(
		(text.match(/^\s*(?:[-*]\s*)?关键词\s*[：:]\s*(.+)$/m) ?? [])[1] ?? "",
	);
	return { main, aux, keywords };
}

/** Parse an H3 Q&A FAQ markdown file into question/answer pairs (read-only manifest). */
export function parseFaqItems(rawText) {
	// FAQ file format: H1 title, then H3 questions followed by paragraph answers.
	const items = [];
	const text = normalizeText(rawText);
	const lines = text.split("\n");
	let question = null;
	let answerLines = [];
	const flush = () => {
		if (question) {
			const answer = firstParagraph(answerLines);
			items.push({ question, answer });
		}
		question = null;
		answerLines = [];
	};
	for (const line of lines) {
		const h3 = line.match(/^###\s+(.+?)\s*$/);
		if (h3) {
			flush();
			question = h3[1].trim();
			continue;
		}
		if (/^##\s+/.test(line)) {
			flush();
			continue;
		}
		if (question) answerLines.push(line);
	}
	flush();
	return items;
}

function makeBlock(style, text, keyPrefix, index) {
	return {
		_type: "block",
		_key: `${keyPrefix}-b${String(index).padStart(3, "0")}`,
		style,
		markDefs: [],
		children: [
			{
				_type: "span",
				_key: `${keyPrefix}-s${String(index).padStart(3, "0")}`,
				text,
				marks: [],
			},
		],
	};
}

function makeListBlock(listItem, text, keyPrefix, index) {
	const block = makeBlock("normal", text, keyPrefix, index);
	block.listItem = listItem;
	block.level = 1;
	return block;
}

/**
 * Convert a Markdown fragment (headings, paragraphs, lists, blockquotes) to
 * Portable Text blocks. No HTML, links, tables or inline marks are expected in
 * the included 06-内容 body sections; any stray markdown markers are kept as
 * plain text rather than interpreted.
 */
export function markdownFragmentToPortableText(lines, keyPrefix, startIndex = 1) {
	const blocks = [];
	let index = startIndex;
	const pushParagraph = (buffer) => {
		const text = buffer.join(" ").replace(/\s+/g, " ").trim();
		if (!text) return;
		blocks.push(makeBlock("normal", text, keyPrefix, index++));
	};

	let buffer = [];

	for (const rawLine of lines) {
		const line = rawLine.replace(/\s+$/, "");
		const trimmed = line.trim();
		if (!trimmed) {
			pushParagraph(buffer);
			buffer = [];
			continue;
		}
		const h3 = trimmed.match(/^###\s+(.+)$/);
		if (h3) {
			pushParagraph(buffer);
			buffer = [];
			blocks.push(makeBlock("h3", h3[1].trim(), keyPrefix, index++));
			continue;
		}
		const h4 = trimmed.match(/^####\s+(.+)$/);
		if (h4) {
			pushParagraph(buffer);
			buffer = [];
			blocks.push(makeBlock("h4", h4[1].trim(), keyPrefix, index++));
			continue;
		}
		const h2 = trimmed.match(/^##\s+(.+)$/);
		if (h2) {
			pushParagraph(buffer);
			buffer = [];
			blocks.push(makeBlock("h2", h2[1].trim(), keyPrefix, index++));
			continue;
		}
		const bullet = trimmed.match(/^[-*]\s+(.+)$/);
		if (bullet) {
			pushParagraph(buffer);
			buffer = [];
			blocks.push(makeListBlock("bullet", bullet[1].trim(), keyPrefix, index++));
			continue;
		}
		const numbered = trimmed.match(/^\d+[.)]\s+(.+)$/);
		if (numbered) {
			pushParagraph(buffer);
			buffer = [];
			blocks.push(makeListBlock("number", numbered[1].trim(), keyPrefix, index++));
			continue;
		}
		const quote = trimmed.match(/^>\s?(.*)$/);
		if (quote) {
			pushParagraph(buffer);
			buffer = [];
			if (quote[1].trim()) blocks.push(makeBlock("blockquote", quote[1].trim(), keyPrefix, index++));
			continue;
		}
		buffer.push(trimmed);
	}
	pushParagraph(buffer);
	return { blocks, nextIndex: index };
}

export function sectionBodyBlocks(includedSections, keyPrefix, startIndex = 1) {
	const blocks = [];
	let index = startIndex;
	for (const section of includedSections) {
		blocks.push(makeBlock("h2", section.heading, keyPrefix, index++));
		const converted = markdownFragmentToPortableText(section.lines, keyPrefix, index);
		blocks.push(...converted.blocks);
		index = converted.nextIndex;
	}
	return { blocks, nextIndex: index };
}

/** Extract plain text from a Portable Text array for validation only. */
export function portableTextToPlainText(blocks) {
	if (!Array.isArray(blocks)) return "";
	const parts = [];
	for (const block of blocks) {
		if (!block || typeof block !== "object") continue;
		if (Array.isArray(block.children)) {
			const text = block.children
				.map((child) => (child && typeof child.text === "string" ? child.text : ""))
				.join("");
			if (text) parts.push(text);
		} else if (typeof block.text === "string") {
			parts.push(block.text);
		}
	}
	return parts.join("\n");
}

/** Semantic Portable Text comparison (ignores _key values and extra metadata). */
export function normalizePortableTextForCompare(value) {
	if (!Array.isArray(value)) return value;
	return value.map((block) => {
		if (!block || typeof block !== "object") return block;
		return {
			_type: block._type ?? null,
			style: block.style ?? "normal",
			listItem: block.listItem ?? null,
			level: block.level ?? null,
			children: Array.isArray(block.children)
				? block.children.map((child) => ({
						_type: child?._type ?? null,
						text: child?.text ?? "",
						marks: Array.isArray(child?.marks) ? [...child.marks] : [],
					}))
				: [],
			markDefs: Array.isArray(block.markDefs)
				? block.markDefs.map((def) => ({ _type: def?._type ?? null, href: def?.href ?? null }))
				: [],
		};
	});
}
