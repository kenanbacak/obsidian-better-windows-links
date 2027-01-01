import { EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { beforeEach, describe, expect, it } from "vitest";
import { buildWindowsLinksDecorations } from "../src/cm6Extension";
import { installFakeDomGlobals } from "./mocks/domShim";

interface CollectedDecoration {
	from: number;
	to: number;
	value: Decoration;
}

function createMockView(doc: string, selectionAnchor = doc.length): EditorView {
	const state = EditorState.create({
		doc,
		selection: { anchor: selectionAnchor },
	});
	return {
		state,
		visibleRanges: [{ from: 0, to: state.doc.length }],
	} as unknown as EditorView;
}

function collectDecorations(
	view: EditorView,
	options?: { showPathIcon?: boolean },
): CollectedDecoration[] {
	const set = buildWindowsLinksDecorations(view, options);
	const collected: CollectedDecoration[] = [];
	const cursor = set.iter();
	while (cursor.value) {
		collected.push({ from: cursor.from, to: cursor.to, value: cursor.value });
		cursor.next();
	}
	return collected;
}

describe("buildWindowsLinksDecorations", () => {
	beforeEach(() => {
		installFakeDomGlobals();
	});

	it("emits a single path icon widget for angle-bracketed paths containing brackets when showPathIcon is true", () => {
		const rawPath = "C:\\xxx\\Export\\2026-12-29 [LR]\\[001] IMG_M10 Mark III_10779.tif";
		const doc = `<${rawPath}>`;
		const view = createMockView(doc, doc.length);

		const decorations = collectDecorations(view, { showPathIcon: true });
		const widgets = decorations.filter((d) => d.value.spec.widget instanceof WidgetType);
		const pathMarks = decorations.filter(
			(d) => d.value.spec.class === "windows-links-path",
		);

		expect(widgets).toHaveLength(1);
		expect(widgets[0].from).toBe(0);
		expect(widgets[0].to).toBe(0);
		expect(widgets[0].value.spec.side).toBe(-1);

		const widget = widgets[0].value.spec.widget as WidgetType;
		const dom = widget.toDOM(view);
		expect(dom.className).toBe("windows-links-icon");
		expect(dom.getAttribute("data-win-path")).toBe(rawPath);
		expect(dom.getAttribute("data-win-path-id")).toBe("1:0");
		expect(dom.getAttribute("title")).toBe(rawPath);
		expect(dom.getAttribute("aria-hidden")).toBe("true");
		expect(widget.ignoreEvent(new Event("mousedown"))).toBe(false);

		const otherView = createMockView(`<${rawPath}>`);
		const otherWidgets = collectDecorations(otherView, { showPathIcon: true }).filter(
			(d) => d.value.spec.widget instanceof WidgetType,
		);
		expect(widget.eq(otherWidgets[0].value.spec.widget as WidgetType)).toBe(true);

		const differentView = createMockView("<C:\\Other\\file.txt>");
		const differentWidgets = collectDecorations(differentView, { showPathIcon: true }).filter(
			(d) => d.value.spec.widget instanceof WidgetType,
		);
		expect(widget.eq(differentWidgets[0].value.spec.widget as WidgetType)).toBe(false);

		expect(pathMarks).toHaveLength(1);
		expect(pathMarks[0].from).toBe(0);
		expect(pathMarks[0].to).toBe(doc.length);
		expect(pathMarks[0].value.spec.attributes?.["data-win-path-id"]).toBe("1:0");
	});

	it("omits icon widgets when showPathIcon is false or omitted while keeping path marks", () => {
		const doc = "<C:\\xxx\\Export\\2026-12-29 [LR]\\[001] IMG_M10 Mark III_10779.tif>";
		const view = createMockView(doc);

		for (const options of [{ showPathIcon: false }, undefined]) {
			const decorations = collectDecorations(view, options);
			const widgets = decorations.filter((d) => d.value.spec.widget instanceof WidgetType);
			const pathMarks = decorations.filter(
				(d) => d.value.spec.class === "windows-links-path",
			);

			expect(widgets).toHaveLength(0);
			expect(pathMarks).toHaveLength(1);
		}
	});

	it("emits exactly one icon widget per path across multiple paths including UNC and Markdown links", () => {
		const uncPath = "\\\\server\\share\\2026 [LR]\\[001] file.tif";
		const mdPath = "C:\\Export\\2026 [LR]\\img.tif";
		const doc = `UNC: <${uncPath}> and [Photos](<${mdPath}>)`;
		const view = createMockView(doc);

		const decorations = collectDecorations(view, { showPathIcon: true });
		const widgets = decorations.filter((d) => d.value.spec.widget instanceof WidgetType);

		expect(widgets).toHaveLength(2);
		expect(widgets[0].from).toBe(doc.indexOf(`<${uncPath}>`));
		expect((widgets[0].value.spec.widget as WidgetType).toDOM(view).getAttribute("data-win-path")).toBe(
			uncPath,
		);
		expect(widgets[1].from).toBe(doc.indexOf("[Photos]"));
		expect((widgets[1].value.spec.widget as WidgetType).toDOM(view).getAttribute("data-win-path")).toBe(
			mdPath,
		);
	});

	it("assigns distinct data-win-path-id values to repeated identical paths on the same line", () => {
		const path = "C:\\Docs\\a.txt";
		const doc = `${path} and ${path}`;
		const view = createMockView(doc);

		const decorations = collectDecorations(view, { showPathIcon: true });
		const widgets = decorations.filter((d) => d.value.spec.widget instanceof WidgetType);
		const pathMarks = decorations.filter(
			(d) => d.value.spec.class === "windows-links-path",
		);

		expect(widgets).toHaveLength(2);
		expect(pathMarks).toHaveLength(2);
		expect(pathMarks[0].value.spec.attributes?.["data-win-path-id"]).toBe("1:0");
		expect(pathMarks[1].value.spec.attributes?.["data-win-path-id"]).toBe("1:18");

		const firstWidget = widgets[0].value.spec.widget as WidgetType;
		const secondWidget = widgets[1].value.spec.widget as WidgetType;
		expect(firstWidget.toDOM(view).getAttribute("data-win-path-id")).toBe("1:0");
		expect(secondWidget.toDOM(view).getAttribute("data-win-path-id")).toBe("1:18");
		expect(firstWidget.eq(secondWidget)).toBe(false);
	});

	it("restores escaped backslash before bracketed segments when cursor is away and omits it when overlapping", () => {
		const rawPath = "C:\\xxx\\Export\\2026-12-29 [LR]\\[001] IMG_M10 Mark III_10779.tif";
		const doc = `<${rawPath}>`;
		const bracketSlashIdx = doc.indexOf("\\[001]");

		const awayView = createMockView(doc, doc.length);
		const awayMarks = collectDecorations(awayView).filter(
			(d) => d.value.spec.class === "windows-links-escaped-backslash",
		);
		expect(awayMarks).toHaveLength(1);
		expect(awayMarks[0].from).toBe(bracketSlashIdx + 1);
		expect(awayMarks[0].to).toBe(bracketSlashIdx + 2);

		const overlappingView = createMockView(doc, bracketSlashIdx + 1);
		const overlappingMarks = collectDecorations(overlappingView).filter(
			(d) => d.value.spec.class === "windows-links-escaped-backslash",
		);
		expect(overlappingMarks).toHaveLength(0);
	});

	it("restores both leading UNC backslash and bracketed backslash in UNC paths, but skips Markdown links", () => {
		const uncDoc = "<\\\\localhost\\c$\\dev\\2026 [LR]\\[001] sample.txt>";
		const uncView = createMockView(uncDoc, uncDoc.length);
		const uncMarks = collectDecorations(uncView).filter(
			(d) => d.value.spec.class === "windows-links-escaped-backslash",
		);
		expect(uncMarks.map((m) => [m.from, m.to])).toEqual([
			[2, 3],
			[uncDoc.indexOf("\\[001]") + 1, uncDoc.indexOf("\\[001]") + 2],
		]);

		const mdDoc = "[Label](<C:\\Export\\[001]\\img.tif>)";
		const mdView = createMockView(mdDoc, mdDoc.length);
		const mdMarks = collectDecorations(mdView).filter(
			(d) => d.value.spec.class === "windows-links-escaped-backslash",
		);
		expect(mdMarks).toHaveLength(0);
	});
});
