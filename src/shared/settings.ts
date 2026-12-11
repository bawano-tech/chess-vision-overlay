export const SETTINGS_STORAGE_KEY = 'cvo:settings';

export type BoardTheme = 'brand' | 'green' | 'brown' | 'blue' | 'gray';
export type UiTheme = 'system' | 'dark' | 'light';
export type PieceSet = 'cburnett' | 'merida';

export interface ExtensionSettings {
  boardTheme: BoardTheme;
  arrowsOnVideo: boolean;
  videoArrowCount: number;
  videoEvalBar: boolean;
  showEvalBar: boolean;
  showBestMoveArrow: boolean;
  uiTheme: UiTheme;
  pieceSet: PieceSet;
  engineLines: number;
  engineThreads: number;
  engineHash: number;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  boardTheme: 'brand',
  arrowsOnVideo: false,
  videoArrowCount: 3,
  videoEvalBar: false,
  showEvalBar: true,
  showBestMoveArrow: true,
  uiTheme: 'dark',
  pieceSet: 'cburnett',
  engineLines: 3,
  engineThreads: 0,
  engineHash: 64,
};

function integer(value: number | undefined, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value!))) : fallback;
}

export function sanitizeSettings(value?: Partial<ExtensionSettings>): ExtensionSettings {
  const settings = { ...DEFAULT_SETTINGS, ...value };
  return {
    boardTheme: ['brand', 'green', 'brown', 'blue', 'gray'].includes(settings.boardTheme) ? settings.boardTheme : 'brand',
    arrowsOnVideo: settings.arrowsOnVideo === true,
    videoArrowCount: integer(settings.videoArrowCount, 1, 3, 3),
    videoEvalBar: settings.videoEvalBar === true,
    uiTheme: ['system', 'dark', 'light'].includes(settings.uiTheme) ? settings.uiTheme : 'dark',
    pieceSet: settings.pieceSet === 'merida' ? 'merida' : 'cburnett',
    showEvalBar: settings.showEvalBar !== false,
    showBestMoveArrow: settings.showBestMoveArrow !== false,
    engineLines: integer(settings.engineLines, 1, 3, 3),
    engineThreads: integer(settings.engineThreads, 0, 4, 0),
    engineHash: integer(settings.engineHash, 16, 256, 64),
  };
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const synced = await chrome.storage.sync.get(SETTINGS_STORAGE_KEY);
  if (synced[SETTINGS_STORAGE_KEY]) return sanitizeSettings(synced[SETTINGS_STORAGE_KEY]);
  const legacy = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  return sanitizeSettings(legacy[SETTINGS_STORAGE_KEY]);
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await chrome.storage.sync.set({ [SETTINGS_STORAGE_KEY]: sanitizeSettings(settings) });
}
