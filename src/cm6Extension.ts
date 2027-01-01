import { syntaxTree } from "@codemirror/language";
import { Extension, Range } from "@codemirror/state";
import {
	Decoration,
	DecorationSet,
	EditorView,
	ViewPlugin,
	ViewUpdate,
	WidgetType,
} from "@codemirror/view";
import { detectWindowsPaths } from "./pathDetector";

const COMMONMARK_ESCAPABLE_PUNCTUATION = new Set(
	Array.from("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"),
);

export interface WindowsLinksEditorExtensionOptions {
	showPathIcon?: boolean;
}

class PathIconWidget extends WidgetType {
	private readonly normalizedPath: string;
	private readonly pathId: string;

	constructor(normalizedPath: string, pathId: string) {
		super();
		this.normalizedPath = normalizedPath;
		this.pathId = pathId;
	}

	eq(other: PathIconWidget): boolean {
		return this.normalizedPath === other.normalizedPath && this.pathId === other.pathId;
	}

	toDOM(): HTMLElement {
		const iconEl = document.createElement("span");
		iconEl.className = "windows-links-icon";
		iconEl.setAttribute("data-win-path", this.normalizedPath);
		iconEl.setAttribute("data-win-path-id", this.pathId);
		iconEl.setAttribute("title", this.normalizedPath);
		iconEl.setAttribute("aria-hidden", "true");
		return iconEl;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

interface CodeRange {
	from: number;
	to: number;
}

function getCodeRangesInSpan(view: EditorView, from: number, to: number): CodeRange[] {
	const ranges: CodeRange[] = [];
	const tree = syntaxTree(view.state);

	tree.iterate({
		from,
		to,
		enter(node) {
			const name = node.name.toLowerCase();
			if (name.includes("code")) {
				ranges.push({ from: node.from, to: node.to });
				return false;
			}
		},
	});

	return ranges;
}

function overlapsCodeRange(ranges: readonly CodeRange[], start: number, end: number): boolean {
	for (const range of ranges) {
		if (start < range.to && end > range.from) {
			return true;
		}
	}
	return false;
}

function selectionOverlapsRange(view: EditorView, from: number, to: number): boolean {
	for (const range of view.state.selection.ranges) {
		if (range.from <= to && range.to >= from) {
			return true;
		}
	}
	return false;
}

export function buildWindowsLinksDecorations(
	view: EditorView,
	options: WindowsLinksEditorExtensionOptions = {},
): DecorationSet {
	const showPathIcon = Boolean(options.showPathIcon);
	const decorations: Range<Decoration>[] = [];
	let lastProcessedLine = -1;

	for (const visibleRange of view.visibleRanges) {
		const codeRanges = getCodeRangesInSpan(view, visibleRange.from, visibleRange.to);
		let pos = visibleRange.from;

		while (pos <= visibleRange.to) {
			const line = view.state.doc.lineAt(pos);
			if (line.number > lastProcessedLine) {
				lastProcessedLine = line.number;

				if (line.text.length > 0) {
					const matches = detectWindowsPaths(line.text);
					for (const match of matches) {
						const matchFrom = line.from + match.start;
						const matchTo = line.from + match.end;
						if (matchFrom >= matchTo || overlapsCodeRange(codeRanges, matchFrom, matchTo)) {
							continue;
						}

						const pathId = `${line.number}:${match.start}`;

						if (showPathIcon) {
							decorations.push(
								Decoration.widget({
									widget: new PathIconWidget(match.normalizedPath, pathId),
									side: -1,
								}).range(matchFrom),
							);
						}

						decorations.push(
							Decoration.mark({
								class: "windows-links-path",
								attributes: {
									"data-win-path": match.normalizedPath,
									"data-win-path-id": pathId,
									"aria-label": match.normalizedPath,
									title: match.normalizedPath,
								},
							}).range(matchFrom, matchTo),
						);

						// Restore backslashes hidden by Obsidian's Live Preview Markdown escape hider
						// (e.g., leading \\ in UNC paths or \[ / \_ / \. inside local and UNC paths).
						if (!match.rawMatch.startsWith("[")) {
							const contentStart = match.isQuoted || match.isAngleBracketed ? 1 : 0;
							const contentEnd =
								match.isQuoted || match.isAngleBracketed
									? match.rawMatch.length - 1
									: match.rawMatch.length;

							for (let i = contentStart; i + 1 < contentEnd; i++) {
								if (
									match.rawMatch[i] === "\\" &&
									COMMONMARK_ESCAPABLE_PUNCTUATION.has(match.rawMatch[i + 1])
								) {
									const escPos = matchFrom + i;
									if (!selectionOverlapsRange(view, escPos, escPos + 2)) {
										decorations.push(
											Decoration.mark({
												class: "windows-links-escaped-backslash",
											}).range(escPos + 1, escPos + 2),
										);
									}
									i++;
								}
							}
						}

						// Mark wrapping quotes ("...") or angle brackets (<...>) so the
						// user setting can hide them cleanly when the cursor is away.
						if (
							(match.isQuoted || match.isAngleBracketed) &&
							matchTo - matchFrom >= 2 &&
							!selectionOverlapsRange(view, matchFrom, matchTo)
						) {
							decorations.push(
								Decoration.mark({
									class: "windows-links-delimiter",
								}).range(matchFrom, matchFrom + 1),
							);
							decorations.push(
								Decoration.mark({
									class: "windows-links-delimiter",
								}).range(matchTo - 1, matchTo),
							);
						}
					}
				}
			}

			if (line.to >= visibleRange.to) {
				break;
			}
			pos = line.to + 1;
		}
	}

	return Decoration.set(decorations, true);
}

const HOVERED_PATH_CLASS = "windows-links-hovered";

function resolveTargetElement(target: EventTarget | null): HTMLElement | null {
	if (target instanceof HTMLElement) {
		return target;
	}
	if (target instanceof Node) {
		return target.parentElement;
	}
	return null;
}

/**
 * Creates the CodeMirror 6 ViewPlugin extension that decorates local Windows
 * and UNC paths in Live Preview and source mode.
 */
export function createWindowsLinksEditorExtension(
	options: WindowsLinksEditorExtensionOptions = {},
): Extension {
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			hoveredPathId: string | null = null;
			private hoveredElements: HTMLElement[] = [];

			constructor(view: EditorView) {
				this.decorations = buildWindowsLinksDecorations(view, options);
			}

			update(update: ViewUpdate): void {
				if (
					update.docChanged ||
					update.viewportChanged ||
					update.selectionSet ||
					syntaxTree(update.startState) !== syntaxTree(update.state)
				) {
					this.clearHover();
					this.decorations = buildWindowsLinksDecorations(update.view, options);
				}
			}

			destroy(): void {
				this.clearHover();
			}

			clearHover(): void {
				for (const el of this.hoveredElements) {
					el.classList.remove(HOVERED_PATH_CLASS);
				}
				this.hoveredElements = [];
				this.hoveredPathId = null;
			}

			setHover(view: EditorView, pathId: string, originEl: HTMLElement): void {
				if (this.hoveredPathId === pathId) {
					return;
				}
				this.clearHover();
				const container = originEl.closest(".cm-line") ?? view.contentDOM;
				const matches = Array.from(
					container.querySelectorAll<HTMLElement>(`[data-win-path-id="${pathId}"]`),
				);
				for (const el of matches) {
					el.classList.add(HOVERED_PATH_CLASS);
				}
				this.hoveredElements = matches;
				this.hoveredPathId = pathId;
			}
		},
		{
			decorations: (pluginInstance) => pluginInstance.decorations,
			eventObservers: {
				mouseover(event, view) {
					const targetEl = resolveTargetElement(event.target);
					const pathEl = targetEl?.closest<HTMLElement>("[data-win-path-id]") ?? null;
					const pathId = pathEl?.dataset.winPathId;
					if (pathEl && pathId) {
						this.setHover(view, pathId, pathEl);
					} else if (this.hoveredPathId !== null) {
						this.clearHover();
					}
				},
				mouseout(event) {
					if (this.hoveredPathId === null) {
						return;
					}
					const relatedEl = resolveTargetElement(event.relatedTarget);
					const nextPathEl = relatedEl?.closest<HTMLElement>("[data-win-path-id]") ?? null;
					if (!nextPathEl || nextPathEl.dataset.winPathId !== this.hoveredPathId) {
						this.clearHover();
					}
				},
				mouseleave() {
					this.clearHover();
				},
			},
		},
	);
}
