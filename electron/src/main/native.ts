// Commands that replace Tauri plugins (clipboard, dialog, opener, app version). They need Electron.
import { app, clipboard, dialog, shell, type BrowserWindow } from "electron";
import type { Commands } from "./commands";

export function nativeCommands(win: BrowserWindow): Commands {
  return {
    app_version: () => app.getVersion(),
    clipboard_read: () => clipboard.readText(),
    clipboard_write: (a) => clipboard.writeText(a.text),
    dialog_open: async (a) => {
      const r = await dialog.showOpenDialog(win, {
        defaultPath: a.defaultPath,
        properties: a.directory ? ["openDirectory", "createDirectory"] : ["openFile"],
      });
      return r.canceled ? null : r.filePaths[0];
    },
    dialog_save: async (a) => {
      const r = await dialog.showSaveDialog(win, { defaultPath: a.defaultPath });
      return r.canceled ? null : r.filePath;
    },
    open_url: (a) => {
      if (!/^(https?|mailto):/i.test(a.url)) throw new Error(`refused to open: ${a.url}`);
      return shell.openExternal(a.url);
    },
    open_path: async (a) => {
      const error = await shell.openPath(a.path);
      if (error) throw new Error(error);
    },
    reveal_path: (a) => shell.showItemInFolder(a.path),
  };
}
