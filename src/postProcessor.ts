import { MarkdownPostProcessorContext } from "obsidian";
import { DetectedWindowsPath, detectWindowsPaths, normalizeWindowsPath } from "./pathDetector";

const SKIP_ELEMENT_SELECTOR = "code, pre, a, script, style, .math, mjx-container";
const COMMONMARK_ESCAPE_REGEX = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;

function unescapeCommonMark(value: string): string {
	return value.replace(COMMONMARK_ESCAPE_REGEX, "$1");
}

function getSectionText(
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
): string | null {
	const sectionInfo = ctx.getSectionInfo(el);
	if (!sectionInfo) {
		return null;
	}
	const lines = sectionInfo.text.split("\n");
	return lines.slice(sectionInfo.lineStart, sectionInfo.lineEnd + 1).join("\n");
}

function buildEscapedPathLookup(sectionText: string | null): Map<string, string> {
	const lookup = new Map<string, string>();
	if (!sectionText) {
		return lookup;
	}
	const rawMatches = detectWindowsPaths(sectionText);
	const literalPaths = new Set(rawMatches.map((match) => match.normalizedPath));

	for (const match of rawMatches) {
		const unescaped = unescapeCommonMark(match.normalizedPath);
		if (unescaped === match.normalizedPath) {
			continue;
		}
		if (!literalPaths.has(unescaped)) {
			lookup.set(unescaped, match.normalizedPath);
		}
		if (
			match.kind === "unc" &&
			unescaped.startsWith("\\") &&
			!unescaped.startsWith("\\\\")
		) {
			const restoredUnc = `\\${unescaped}`;
			if (restoredUnc !== match.normalizedPath && !literalPaths.has(restoredUnc)) {
				lookup.set(restoredUnc, match.normalizedPath);
			}
		}
	}

	return lookup;
}

function safeDecodeUri(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function enhanceExistingAnchors(
	el: HTMLElement,
	allowCollapsedUncPrefix: boolean,
	escapedPathLookup: ReadonlyMap<string, string>,
): void {
	const anchors = el.querySelectorAll<HTMLAnchorElement>("a");
	for (const anchor of Array.from(anchors)) {
		if (anchor.classList.contains("windows-links-path")) {
			continue;
		}
		const href = anchor.getAttribute("href");
		if (!href) {
			continue;
		}
		const normalized =
			normalizeWindowsPath(href, { allowCollapsedUncPrefix }) ??
			normalizeWindowsPath(safeDecodeUri(href), { allowCollapsedUncPrefix });
		if (!normalized) {
			continue;
		}
		const resolvedPath =
			escapedPathLookup.get(normalized.normalizedPath) ?? normalized.normalizedPath;
		anchor.classList.add("windows-links-path");
		anchor.dataset.winPath = resolvedPath;
		if (!anchor.getAttribute("aria-label")) {
			anchor.setAttribute("aria-label", resolvedPath);
		}
		if (!anchor.getAttribute("title")) {
			anchor.setAttribute("title", resolvedPath);
		}
		// Restore stripped backslashes (e.g. leading \\ or \[) in autolink display text
		const currentText = anchor.textContent ?? "";
		if (escapedPathLookup.has(currentText)) {
			anchor.textContent = resolvedPath;
		} else if (
			normalized.kind === "unc" &&
			currentText.startsWith("\\") &&
			!currentText.startsWith("\\\\")
		) {
			anchor.textContent = `\\${currentText}`;
		}
	}
}

function populateLinkContent(link: HTMLAnchorElement, match: DetectedWindowsPath): void {
	if (match.isQuoted || match.isAngleBracketed) {
		const openChar = match.isQuoted ? "\"" : "<";
		const closeChar = match.isQuoted ? "\"" : ">";

		link.createSpan({ cls: "windows-links-delimiter", text: openChar });
		link.appendText(match.normalizedPath);
		link.createSpan({ cls: "windows-links-delimiter", text: closeChar });
		return;
	}

	link.textContent = match.displayText;
}

/**
 * Post-processes rendered Markdown elements in Reading View to convert plain-text
 * and Markdown-linked Windows/UNC paths into interactive links.
 */
export function processReadingViewLinks(
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
): void {
	const sectionText = getSectionText(el, ctx);
	const allowCollapsedUncPrefix =
		sectionText === null ? true : sectionText.includes("\\\\");
	const escapedPathLookup = buildEscapedPathLookup(sectionText);
	enhanceExistingAnchors(el, allowCollapsedUncPrefix, escapedPathLookup);

	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	const candidateNodes: Text[] = [];

	let currentNode = walker.nextNode();
	while (currentNode) {
		if (currentNode.nodeType === Node.TEXT_NODE) {
			const textNode = currentNode as Text;
			const parentEl = textNode.parentElement;
			if (parentEl && !parentEl.closest(SKIP_ELEMENT_SELECTOR)) {
				candidateNodes.push(textNode);
			}
		}
		currentNode = walker.nextNode();
	}

	for (const textNode of candidateNodes) {
		const text = textNode.nodeValue;
		if (!text) {
			continue;
		}
		const matches = detectWindowsPaths(text, { allowCollapsedUncPrefix });
		if (matches.length === 0) {
			continue;
		}

		const fragment = createFragment();
		let cursor = 0;

		for (const match of matches) {
			if (match.start > cursor) {
				fragment.appendText(text.slice(cursor, match.start));
			}

			const restoredPath = escapedPathLookup.get(match.normalizedPath);
			const effectiveMatch: DetectedWindowsPath = restoredPath
				? {
						...match,
						normalizedPath: restoredPath,
						displayText:
							match.isQuoted || match.isAngleBracketed
								? match.displayText
								: restoredPath,
					}
				: match;

			const link = fragment.createEl("a", {
				cls: "windows-links-path external-link",
				href: "#",
				title: effectiveMatch.normalizedPath,
				attr: {
					"data-win-path": effectiveMatch.normalizedPath,
					"aria-label": effectiveMatch.normalizedPath,
				},
			});
			populateLinkContent(link, effectiveMatch);

			cursor = match.end;
		}

		if (cursor < text.length) {
			fragment.appendText(text.slice(cursor));
		}

		textNode.replaceWith(fragment);
	}
}
