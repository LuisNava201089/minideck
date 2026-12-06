// Tipos de model.js (que el navegador carga tal cual, sin compilar).
export interface ComboEvent {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}
export interface Option {
  value: string;
  label: string;
}
export type RawItem = Record<string, unknown> & { id: string; buttons?: RawItem[] };
export interface RawDoc {
  version: 2;
  profiles: { id: string; name: string; buttons: RawItem[] }[];
}

export const MODIFIER_ORDER: string[];
export const ALLOWED_KEYS: string[];
export function keyFromCode(code: string): string | null;
export function isModifierName(name: string): boolean;
export function comboFromEvent(event: ComboEvent): { keys: string[]; done: boolean; unsupported: boolean };
export function parseKeys(text: string): string[];
export function hotkeyProblem(keys: unknown): string | null;
export function formatKeys(keys: string[], platform?: string): string;
export function slugify(text: string, fallback?: string): string;
export function uniqueId(base: string, taken: Set<string>): string;
export function collectIds(doc: RawDoc): Set<string>;
export function cloneWithNewIds<T extends RawItem>(item: T, taken: Set<string>): T;
export function itemKind(item: RawItem): "button" | "folder" | "scenes";
export interface IconDefaults {
  [type: string]: string | Record<string, string>;
}
export function defaultIconName(item: RawItem, defaults: IconDefaults): string | null;
export function iconProblem(item: RawItem, names: Set<string>): string | null;
export const ICON_HASH_RE: RegExp;
export function iconImageProblem(item: RawItem): string | null;
export type IconFetchRequest = { source: "app"; target: string } | { source: "steam" | "web"; url: string };
export function iconFetchRequest(item: RawItem, platform: string): IconFetchRequest | null;
export function dangerReasons(item: RawItem): string[];
export function hasShell(item: RawItem): boolean;
export function sendsKeys(item: RawItem): boolean;
export const MAX_TEXT: number;
export function textProblem(text: unknown): string | null;
export function textColorOn(hex: string): string;
export const ACTION_TYPES: Option[];
export const MEDIA_KEYS: Option[];
export const MIC_OPS: Option[];
export const OBS_OPS: Option[];
export const OBS_SPECIAL_INPUTS: string[];
export function defaultAction(type: string): Record<string, unknown>;
export function actionSummary(action: unknown, platform?: string): string;
export const ERROR_TEXT: Record<string, string>;
export function describeError(code: string): string;
export function describeIconError(code: string): string;
export const SWATCHES: string[];
