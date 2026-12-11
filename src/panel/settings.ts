import {
  loadSettings, sanitizeSettings, saveSettings, SETTINGS_STORAGE_KEY, type ExtensionSettings,
} from '../shared/settings';

export async function bindSettings(
  form: HTMLFormElement,
  apply: (settings: ExtensionSettings) => void,
): Promise<void> {
  function update(settings: ExtensionSettings): void {
    for (const [name, value] of Object.entries(settings)) {
      const input = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = Boolean(value);
      else input.value = String(value);
    }
    apply(settings);
  }

  update(await loadSettings());
  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('change', () => {
    const data = new FormData(form);
    const settings = sanitizeSettings({
      boardTheme: data.get('boardTheme') as ExtensionSettings['boardTheme'],
      uiTheme: data.get('uiTheme') as ExtensionSettings['uiTheme'],
      pieceSet: data.get('pieceSet') as ExtensionSettings['pieceSet'],
      arrowsOnVideo: data.has('arrowsOnVideo'),
      videoArrowCount: Number(data.get('videoArrowCount')),
      videoEvalBar: data.has('videoEvalBar'),
      showEvalBar: data.has('showEvalBar'),
      showBestMoveArrow: data.has('showBestMoveArrow'),
      engineLines: Number(data.get('engineLines')),
      engineThreads: Number(data.get('engineThreads')),
      engineHash: (form.elements.namedItem('engineHash') as HTMLInputElement).valueAsNumber,
    });
    update(settings);
    void saveSettings(settings).catch(error => {
      form.querySelector('output')!.textContent = 'Settings could not be saved.';
      console.warn('Panel settings', error);
    });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes[SETTINGS_STORAGE_KEY]) {
      update(sanitizeSettings(changes[SETTINGS_STORAGE_KEY].newValue));
    }
  });
}
