const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const {
    app, BrowserWindow, Menu, Tray, Notification, nativeImage,
    screen, ipcMain, dialog, globalShortcut, clipboard, crashReporter, net
} = require("electron/main");
const Store = require("electron-store");
const Logger = require("electron-log");
const { autoUpdater } = require("electron-updater");
const squirrelStartup = require("electron-squirrel-startup");

const { generateRandomUUID } = require("./global/UUID/script.com.js");
const { Security } = require("./app/security.js");
const { Translator } = require("./app/translate.js");
const { CreateBadgeIcon } = require("./app/badge.js");
const { MediaWikiOAuth2 } = require("./wikipedia/oauth2.js");
const { MediaWikiAPI } = require("./wikipedia/api.js");

const { LoadConfig } = require("./configs.js");

const DiscordRPC = require("discord-rpc");

let startupProtocolUrl = process.argv.find(arg => arg.startsWith("wikishield://")) ?? null;
let startupInitializationComplete = false;
app.on("open-url", (event, url) => {
    if (!startupInitializationComplete) {
        event.preventDefault();
        startupProtocolUrl = url;
    }
});

// constants
const __dev__ = process.env.NODE_ENV === "development" || process.env.ELECTRON_ENV === "development" || !app.isPackaged;
const __servers__ = require("./servers.js");
const __userAgent__ = `WikiShield-App/${app.getVersion()} (https://en.wikipedia.org/wiki/Wikipedia:WikiShield; lunizunie@gmail.com)`;

// process-wide unhandled error handling
process.on("uncaughtException", (error, origin) => {
    Logger.error(`Uncaught exception (${origin}): ${error.stack || error}`);
    dialog.showErrorBox("An unexpected error occurred", `An unexpected error occurred (${origin}):\n\n${error.stack || error}`);
});

process.on("unhandledRejection", (reason, promise) => {
    Logger.error(`Unhandled promise rejection: ${reason.stack || reason}`);
    dialog.showErrorBox("An unexpected error occurred", `An unexpected error occurred (unhandled promise rejection):\n\n${reason.stack || reason}`);
});

// global references
const glob = {
    quitting: false,
    updateInstalling: false,

    windows: {
        main: null,
        signin: null,
        authorize: null,
        translation: null,
        updateSplash: null
    },

    window: {
        x: null,
        y: null,
        width: null,
        height: null,
        isMaximized: true,
        isFullScreen: false
    },

    server: null,

    accounts: [ ],
    account: null,
    rememberAccounts: false,

    discordRPC: false,
    notifications: true,

    python: null,
    mwapi: null,
};

// single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock)
    app.quit();

// process
if (process.platform === "win32")
    app.setAppUserModelId("me.luni.wikishield");

// Check if updating
const updateInstallCheck = () => {
    const updateDir = path.join(path.dirname(app.getPath("exe")), "..\\Update.exe");
    return fs.existsSync(updateDir) ||
           process.argv.some(arg => arg.includes("squirrel")) ||
           fs.existsSync(path.join(app.getPath("userData"), "pending-update"));
};

if (squirrelStartup || updateInstallCheck()) {
    glob.updateInstalling = true;
    Logger.info("Update installation detected, showing update splash screen");
}

// GPU / media flags
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-accelerated-video-decode");
app.commandLine.appendSwitch("enable-features", "VaapiVideoDecoder,VaapiVideoEncoder,CanvasOopRasterization");
app.commandLine.appendSwitch("disable-features", "HardwareMediaKeyHandling");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

// listen for custom protocol (wikishield://)
if (process.defaultApp) {
    if (process.argv.length >= 2)
        app.setAsDefaultProtocolClient("wikishield", process.execPath, [ path.resolve(process.argv[1]) ]);
} else
    app.setAsDefaultProtocolClient("wikishield");

app.on("second-instance", (event, argv) => {
    if (glob.updateInstalling)
        return ShowUpdateSplashScreen();

    const url = argv.find(arg => arg.startsWith("wikishield://"));
    if (url) {
        app.emit("open-url", event, url);
        event.preventDefault();
    }

    if (glob.windows.main && !glob.windows.main.isDestroyed()) {
        if (glob.windows.main.isMinimized())
            glob.windows.main.restore();
        if (!glob.windows.main.isVisible())
            glob.windows.main.show();
        glob.windows.main.focus();
        glob.windows.main.moveTop();
    } else if (glob.windows.signin && !glob.windows.signin.isDestroyed()) {
        glob.windows.signin.focus();
        glob.windows.signin.moveTop();
    } else if (glob.windows.updateSplash && !glob.windows.updateSplash.isDestroyed()) {
        glob.windows.updateSplash.focus();
        glob.windows.updateSplash.moveTop();
    }
});

// memory
function logMemoryUsage() {
    const memoryUsage = process.memoryUsage();
    Logger.debug('Memory Usage (Main Process):', {
        rss: `${(memoryUsage.rss / 1024 / 1024).toFixed(2)} MB`,
        heapTotal: `${(memoryUsage.heapTotal / 1024 / 1024).toFixed(2)} MB`,
        heapUsed: `${(memoryUsage.heapUsed / 1024 / 1024).toFixed(2)} MB`,
        external: `${(memoryUsage.external / 1024 / 1024).toFixed(2)} MB`,
    });
}

setInterval(() => {
    const memory = process.memoryUsage();
    Logger.debug("Memory Usage (Main Process):", {
        rss: `${(memory.rss / 1024 / 1024).toFixed(2)} MB`,
        heapTotal: `${(memory.heapTotal / 1024 / 1024).toFixed(2)} MB`,
        heapUsed: `${(memory.heapUsed / 1024 / 1024).toFixed(2)} MB`,
        external: `${(memory.external / 1024 / 1024).toFixed(2)} MB`,
    });
}, 10000);

// storage
const store = new Store({
    clearInvalidConfig: true,
    defaults: {
        window: {
            x: null,
            y: null,
            width: null,
            height: null,
            isMaximized: true,
            isFullScreen: false
        },

        server: __servers__[0].host,

        accounts: { },
        account: null,
        rememberAccounts: false,

        discordRPC: false,
        notifications: true,
    }
});

glob.window = store.get("window", { x: null, y: null, width: null, height: null, isMaximized: true, isFullScreen: false });

glob.server = store.get("server", __servers__[0].host);

glob.rememberAccounts = store.get("rememberAccounts", false);

glob.discordRPC = store.get("discordRPC", false);
glob.notifications = store.get("notifications", true);

// app crash reporter
crashReporter.start({ uploadToServer: false });

// logging
Logger.transports.file.file = path.join(app.getPath("userData"), "logs", "wikishield.log");
Logger.transports.file.level = __dev__ ? "debug" : "info";
Logger.transports.file.format = "[{y}-{m}-{d} {h}:{i}:{s}] [{level}] {text}";

// Auto-updater configuration
autoUpdater.logger = Logger;
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.allowPrerelease = false;
autoUpdater.allowDowngrade = false;

if (process.platform === "darwin")
    autoUpdater.verifyUpdateCodeSignature = false;

autoUpdater.on("checking-for-update", () => Logger.debug("Checking for updates..."));
autoUpdater.on("update-available", info => {
    Logger.info(`Found version ${info.version} (url: ${info.files[0]?.url?.split('/').pop() || 'unknown'})`);
    NotificationHandler.send({
        title: "Update Available",
        body: `Version ${info.version} is available and will be downloaded automatically.`,
    });
});
autoUpdater.on("update-not-available", info => {
    Logger.info(`Update for version ${app.getVersion()} is not available (latest version: ${info.version}, downgrade is disallowed).`);
});
autoUpdater.on("download-progress", progressObj =>
    Logger.debug(`Download speed: ${progressObj.bytesPerSecond} - Downloaded ${progressObj.percent.toFixed(2)}% (${progressObj.transferred}/${progressObj.total})`)
);
autoUpdater.on("error", err => {
    Logger.error(`Auto-updater error: ${err == null ? "unknown" : (err.stack || err).toString()}`);

    if (process.platform === "darwin" && err.message.includes("code failed to satisfy specified code requirement"))
        Logger.warn("macOS code signature validation failed - this is expected on unsigned builds. Attempting fallback update...");

    if (!(err.message.includes("net::") || err.message.includes("ENOTFOUND") || err.message.includes("404") || err.message.includes("status 404") || err.message.includes("Cannot download")))
        dialog.showErrorBox("Update Error", `An error occurred while updating: ${err.message}`);
});
autoUpdater.on("update-downloaded", info => {
    Logger.info(`New version ${info.version} has been downloaded to ${autoUpdater.downloadedUpdateHelper?.cacheDir || 'pending directory'}`);
    NotificationHandler.send({
        title: "Update Ready to Install",
        body: `Version ${info.version} has been downloaded and will be installed when you quit the app.`,
    })
});

// external apps
const DISCORD_RPC_CLIENT_ID = "1479626156545147131";

let RPC = null;
let quittingAfterRPCShutdown = false;

async function setDiscordRPCActivity(client) {
    if (!client)
        return;

    await client.setActivity({
        startTimestamp: Date.now(),
        largeImageKey: "icon",
        largeImageText: "WikiShield",
    });
}

async function enableDiscordRPC() {
    if (RPC)
        return;

    const client = new DiscordRPC.Client({ transport: "ipc" });
    RPC = client;

    client.on("ready", () => {
        if (RPC !== client)
            return;

        setDiscordRPCActivity(client).catch(err => Logger.error(`Failed to set Discord RPC activity: ${err.stack || err}`));
    });

    client.on("error", err => Logger.error(`Discord RPC error: ${err.stack || err}`));

    try {
        await client.login({ clientId: DISCORD_RPC_CLIENT_ID });
    } catch (err) {
        if (RPC === client)
            RPC = null;
        throw err;
    }
}

async function disableDiscordRPC() {
    const client = RPC;
    RPC = null;

    if (!client)
        return;

    try {
        await client.clearActivity();
    } catch (err) {
        Logger.error(`Failed to clear Discord RPC activity: ${err.stack || err}`);
    }

    try {
        await client.destroy();
    } catch (err) {
        Logger.error(`Failed to disconnect from Discord RPC: ${err.stack || err}`);
    }
}

if (glob.discordRPC)
    enableDiscordRPC().catch(err => Logger.error(`Failed to connect to Discord RPC: ${err.stack || err}`));

// windows
function UpdateMenu(options = { }) {
    const __mac__ = process.platform === "darwin";
    const template = [
        {
            label: glob.account ? `${glob.account.username}@${glob.server}` : "Logged out",
            submenu: [
                {
                    label: "Servers",
                    type: "submenu",
                    submenu: __servers__.map(server => server.name === "seperator" ? { type: "separator" } : {
                        label: server.name,
                        type: "checkbox",
                        click: () => {
                            glob.server = server.host;
                            store.set("server", server.host);

                            if (glob.windows.main)
                                glob.windows.main.reload();

                            UpdateMenu(options);
                        },
                        checked: glob.server === server.host
                    })
                },
                { type: "separator" },
                ...Object.entries(glob.accounts)
                    .sort(([ , a ], [ , b ]) => new Date(a.lastUsed || 0) < new Date(b.lastUsed || 0) ? 1 : -1)
                    .map(([ username, account ]) => ({
                        label: `${username}${account.valid ? "" : " (signed out)"}`,
                        type: "submenu",
                        submenu: [
                            {
                                label: "Switch to account",
                                click: () => {
                                    glob.account = account;
                                    if (glob.rememberAccounts)
                                        store.set("account", username);

                                    if (glob.windows.main)
                                        glob.windows.main.reload();

                                    UpdateMenu(options);
                                },
                                enabled: glob.account !== account && account.valid
                            },
                            {
                                label: "Remove account",
                                click: async () => {
                                    delete glob.accounts[username];
                                    if (glob.rememberAccounts)
                                        store.set("accounts", await Security.encryptAccounts(glob.accounts));

                                    if (glob.account === account) {
                                        glob.account = null;
                                        if (glob.rememberAccounts)
                                            store.set("account", null);

                                        if (glob.windows.main)
                                            glob.windows.main.close();

                                        BuildWindow.signin();
                                    }

                                    UpdateMenu(options);
                                },
                            }
                        ]
                    })),
                { type: "separator" },
                {
                    label: "Logout",
                    click: async () => {
                        delete glob.accounts[glob.account.username];
                        glob.account = null;
                        if (glob.rememberAccounts) {
                            store.set("account", null);
                            store.set("accounts", await Security.encryptAccounts(glob.accounts));
                        }

                        if (glob.windows.main)
                            glob.windows.main.close();

                        BuildWindow.signin();
                    }
                },
                {
                    label: "Account Manager",
                    click: () => BuildWindow.signin()
                },
                ...(__mac__ ? [ { type: "separator" }, { role: "quit" } ] : [ ])
            ]
        },
        {
            label: "Settings",
            submenu: [
                {
                    label: "Notifications",
                    type: "checkbox",
                    click() {
                        glob.notifications = !glob.notifications;
                        store.set("notifications", glob.notifications);
                    },
                    checked: glob.notifications
                },
                {
                    label: "Discord Activity",
                    type: "checkbox",
                    click() {
                        glob.discordRPC = !glob.discordRPC;
                        store.set("discordRPC", glob.discordRPC);

                        if (glob.discordRPC) {
                            enableDiscordRPC().catch(err => Logger.error(`Failed to connect to Discord RPC: ${err.stack || err}`));
                        } else
                            disableDiscordRPC();
                    },
                    checked: glob.discordRPC
                }
            ]
        },
        {
            label: "Edit",
            submenu: [
                { role: "undo" },
                { role: "redo" },
                { type: "separator" },
                { role: "selectAll" },
                { type: "separator" },
                { role: "cut" },
                { role: "copy" },
                { role: "paste" },
                { role: "pasteAndMatchStyle" },
                { type: "separator" },
                ...(__mac__ ? [
                    {
                        label: "Typing",
                        submenu: [
                            { role: "showSubstitutions" },
                            { role: "toggleSmartQuotes" },
                            { role: "toggleSmartDashes" },
                            { role: "toggleTextReplacement" },
                            { role: "toggleSpellChecker" }
                        ]
                    }
                ] : [
                    { role: "toggleSpellChecker" }
                ])
            ]
        },
        {
            label: "View",
            submenu: [
                { role: "reload" },
                { role: "forcereload" },
                { type: "separator" },
                { role: "resetzoom" },
                { role: "zoomin" },
                { role: "zoomout" },
                { type: "separator" },
                { role: "minimize" },
                { role: "togglefullscreen" }
            ]
        },
        {
            label: "Browser",
            submenu: [
                {
                    label: "Home",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-browser");
                    }
                },
                { type: "separator" },
                {
                    label: "Wikipedia",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Main_Page`);
                    }
                },
                {
                    label: "AIV",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Wikipedia:Administrator_intervention_against_vandalism`);
                    }
                },
                {
                    label: "UAA",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Wikipedia:Usernames_for_administrator_attention`);
                    }
                },
                {
                    label: "RFPP",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Wikipedia:Requests_for_page_protection`);
                    }
                },
                { type: "separator" },
                {
                    label: "Recent Changes",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Special:RecentChanges`);
                    }
                },
                {
                    label: "Watchlist",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Special:Watchlist`);
                    }
                },
                {
                    label: "Logs",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Special:Logs`);
                    }
                },
                { type: "separator" },
                {
                    label: "User Page",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Special:MyPage`);
                    }
                },
                {
                    label: "Talk Page",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Special:MyTalk`);
                    }
                },
                {
                    label: "Contributions",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", `https://${glob.server}/wiki/Special:MyContributions`);
                    }
                },
            ],
            enabled: options?.browser ?? false
        },
        {
            label: "Help",
            submenu: [
                {
                    label: "WikiShield",
                    click() {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-url", "https://en.wikipedia.org/wiki/Wikipedia:WikiShield");
                    }
                },
                {
                    label: "Changelog",
                    click: () => {
                        if (glob.windows.main)
                            glob.windows.main.webContents.send("open-changelog");
                    },
                    enabled: options?.help?.changelog ?? false
                },
                { type: "separator" },
                {
                    label: "Check for Updates...",
                    click: () => {
                        autoUpdater
                            .checkForUpdates()
                            .then(result => {
                                if (!result || result.updateInfo.version === app.getVersion())
                                    dialog.showMessageBox({
                                        type: "info",
                                        title: "No Updates",
                                        message: `Latest version running (${app.getVersion()})`,
                                        buttons: [ "OK" ]
                                    });
                            })
                            .catch(err => {
                                if (!(err.message.includes("net::") || err.message.includes("ENOTFOUND") || err.message.includes("404") || err.message.includes("status 404") || err.message.includes("Cannot download")))
                                    dialog.showErrorBox("Update Check Failed", `Failed to check for updates: ${err.message}`);
                                Logger.error(`Manual update check failed: ${err.message}`);
                            });
                    }
                },
                { type: "separator" },
                ...(__dev__ ? [
                    { role: "toggleDevTools" },
                    { type: "separator" }
                ] : [ ]),
                { type: "separator" },
                { role: "about" },
            ]
        }
    ];

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function BuildTray() {
    const tray = new Tray(nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")));
    tray.setToolTip("WikiShield");

    tray.on("click", () => {
        if (glob.windows.main.isVisible())
            glob.windows.main.minimize();
        else {
            glob.windows.main.restore();
            glob.windows.main.focus();
        }
    });

    const contextMenu = Menu.buildFromTemplate([
        {
            label: "Quit WikiShield",
            click: () => {
                glob.quitting = true;
                app.quit();
            }
        }
    ]);
    tray.setContextMenu(contextMenu);

    return tray;
}

function ShowUpdateSplashScreen() {
    if (glob.windows.updateSplash && !glob.windows.updateSplash.isDestroyed())
        return;

    glob.windows.updateSplash = new BrowserWindow({
        width: 500,
        height: 300,
        frame: false,
        resizable: false,
        maximizable: false,
        minimizable: false,
        backgroundColor: "#1e1e1e",
        icon: nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")),
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            enableRemoteModule: false,
            sandbox: true,
            disableBlinkFeatures: "Auxclick"
        }
    });

    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>body{margin:0;padding:0;display:flex;justify-content:center;align-items:center;height:100vh;background:linear-gradient(135deg, #1e1e1e 0%, #2d2d2d 100%);font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;color:#ffffff;}.container{text-align:center;padding:40px;}.spinner{width:50px;height:50px;border:4px solid rgba(255, 255, 255, .2);border-top:4px solid #5a9fd4;border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 20px;}@keyframes spin{0%{transform:rotate(0deg);}100%{transform:rotate(360deg);}}h1{margin:0 0 10px 0;font-size:24px;font-weight:600;}p{margin:0;font-size:14px;color:#b0b0b0;line-height:1.5;}</style></head><body><div class="container"><div class="spinner"></div><h1>Updating WikiShield</h1><p>Please wait while we install the latest version...<br/>This won't take long.</p></div></body></html>`;

    glob.windows.updateSplash.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));

    glob.windows.updateSplash.setMenuBarVisibility(false);
    glob.windows.updateSplash.setAlwaysOnTop(true);
    glob.windows.updateSplash.center();
    glob.windows.updateSplash.show();
}

function CloseUpdateSplashScreen() {
    if (glob.windows.updateSplash && !glob.windows.updateSplash.isDestroyed()) {
        glob.windows.updateSplash.close();
        glob.windows.updateSplash = null;
    }
}

class BuildWindow {
    static main() {
        if (glob.quitting) return;
        if (glob.updateInstalling)
            return ShowUpdateSplashScreen();
        if (glob.account === null)
            return BuildWindow.signin();
        else if (glob.windows.main)
            glob.windows.main.close();

        if (glob.windows.signin) {
            glob.windows.signin.close();
            glob.windows.signin = null;
        }

        const primary = screen.getPrimaryDisplay();
        glob.windows.main = new BrowserWindow({
            modal: true,
            x: glob.window.x ?? undefined,
            y: glob.window.y ?? undefined,
            width: glob.window.width ?? primary.workAreaSize.width,
            height: glob.window.height ?? primary.workAreaSize.height,
            show: false,
            backgroundColor: "#1e1e1e",
            icon: nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")),
            webPreferences: {
                preload: path.join(__dirname, "preload", "main.js"),
                contextIsolation: true,
                nodeIntegration: false,
                enableRemoteModule: false,
                sandbox: true,
                v8CacheOptions: "code",
                disableBlinkFeatures: "Auxclick",
                backgroundThrottling: false,
            }
        });

        UpdateMenu({ });

        glob.windows.main.webContents.on("context-menu", (event, params) => {
            if (!params.linkURL && params.selectionText)
                try {
                    params.linkURL = new URL(params.selectionText).href;
                    params.linkText = params.selectionText;
                } catch (e) { }

            const contextMenu = Menu.buildFromTemplate([
                ...(params.editFlags.canCopy ? [ { role: "copy" } ] : [ ]),
                ...(params.editFlags.canCut ? [ { role: "cut" } ] : [ ]),
                ...(params.editFlags.canPaste ? [ { role: "paste" } ] : [ ]),
                { type: "separator" },
                { role: "selectAll" },
                ...(params.linkURL ? [
                    { type: "separator" },
                    {
                        label: "Copy Link Address",
                        click: () => clipboard.writeText(params.linkURL)
                    },
                    {
                        label: "Open Link in New Tab",
                        click: () => glob.windows.main.webContents.send("open-url", params.linkURL)
                    },
                    {
                        label: "Open Link in External Browser",
                        click: () => Security.openExternal(params.linkURL)
                    },
                ] : [ ]),
                ...(params.selectionText ? [
                    { type: "separator" },
                    {
                        label: "Translate",
                        click: async () => {
                            BuildWindow.translation(glob.windows.main);
                            const result = await Translator.translate(glob, params.selectionText);
                            if (result && glob.windows.translation)
                                glob.windows.translation.webContents.send("set-translation", {
                                    before: params.selectionText,
                                    after: result.text,
                                    language: result.language,
                                    target: result.target
                                });
                            else
                                dialog.showErrorBox("Translation Error", "An error occurred while translating the selected text.");
                        }
                    }
                ] : [ ]),
                ...(__dev__ ? [
                    { type: "separator" },
                    {
                        label: "Inspect Element",
                        click: () => {
                            glob.windows.main.webContents.inspectElement(params.x, params.y);
                        }
                    }
                ] : [ ])
            ]);
            contextMenu.popup(glob.windows.main, params.x, params.y);
        });

        glob.windows.main.webContents.executeJavaScript(`
            document.addEventListener("auxclick", event => {
                if (event.button === 1) {
                    const $link = event.target.closest("a[href]");
                    if ($link) {
                        event.preventDefault();
                        electron.openInBrowser($link.href);
                    }
                }
            }, true);
        `);

        glob.windows.main.loadFile(path.join(__dirname, "src", "wikishield", "index.html"));

        glob.windows.main.once("ready-to-show", () => {
            if (!glob.windows.main)
                return;

            if (glob.window.isMaximized)
                glob.windows.main.maximize();
            if (glob.window.isFullScreen)
                glob.windows.main.setFullScreen(true);
            glob.windows.main.show();
        });

        glob.windows.main.on("close", event => {
            if (!glob.windows.main)
                return;

            glob.windows.main.webContents.send("beforeunload");

            const { x, y, width, height } = glob.windows.main.getBounds();
            glob.window.x = x;
            glob.window.y = y;
            glob.window.width = width;
            glob.window.height = height;
            glob.window.isMaximized = glob.windows.main.isMaximized();
            glob.window.isFullScreen = glob.windows.main.isFullScreen();
            store.set("window", glob.window);

            event.preventDefault();

            Popup.closeAll();
            glob.windows.translation?.close();

            ipcMain.once("unloaded", () => {
                if (!glob.windows.main)
                    return;

                glob.windows.main.destroy();
                glob.windows.main = null;
            });
            setTimeout(() => {
                if (!glob.windows.main)
                    return;

                glob.windows.main.destroy();
                glob.windows.main = null;
            }, 250);
        });

        return glob.windows.main;
    }
    static signin() {
        if (glob.quitting) return;
        if (glob.windows.signin)
            glob.windows.signin.close();
        if (glob.windows.main)
            glob.windows.main.close();
        if (glob.windows.authorize) {
            glob.windows.authorize.close();
            glob.windows.authorize = null;
        }

        const { width, height } = screen.getPrimaryDisplay().workAreaSize;
        const vmin = Math.min(width, height);

        glob.windows.signin = new BrowserWindow({
            modal: true,
            show: false,
            width: Math.floor(vmin * .9),
            height: Math.floor(vmin * .7),
            frame: false,
            resizable: false,
            maximizable: false,
            minimizable: false,
            backgroundColor: "#1e1e1e",
            icon: nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")),
            webPreferences: {
                preload: path.join(__dirname, "preload", "signin.js"),
                contextIsolation: true,
                nodeIntegration: false,
                enableRemoteModule: false,
                sandbox: true,
                v8CacheOptions: "code",
                disableBlinkFeatures: "Auxclick",
                backgroundThrottling: false
            }
        });

        glob.windows.signin.webContents.on("context-menu", (event, params) => {
            const contextMenu = Menu.buildFromTemplate([
                ...(params.editFlags.canCopy ? [ { role: "copy" } ] : [ ]),
                ...(params.editFlags.canCut ? [ { role: "cut" } ] : [ ]),
                ...(params.editFlags.canPaste ? [ { role: "paste" } ] : [ ]),
                { type: "separator" },
                { role: "selectAll" },
                ...(__dev__ ? [
                    { type: "separator" },
                    {
                        label: "Inspect Element",
                        click: () => {
                            glob.windows.signin.webContents.inspectElement(params.x, params.y);
                        }
                    }
                ] : [ ])
            ]);
            contextMenu.popup(glob.windows.signin, params.x, params.y);
        });

        glob.windows.signin.loadFile(path.join(__dirname, "src", "signin", "index.html"));
        glob.windows.signin.setMenuBarVisibility(false);

        glob.windows.signin.once("ready-to-show", () => glob.windows.signin.show());

        glob.windows.signin.on("close", () => {
            if (glob.windows.authorize) {
                glob.windows.authorize.close();
                glob.windows.authorize = null;
            }

            glob.windows.signin = null;
            if (glob.account === null)
                app.quit();
        });

        return glob.windows.signin;
    }
    static authorize() {
        if (glob.quitting) return;
        if (glob.windows.authorize)
            glob.windows.authorize.close();

        if (glob.windows.main)
            glob.windows.main.close();

        glob.windows.authorize = new BrowserWindow({
            parent: glob.windows.signin || null,
            modal: true,
            show: false,
            frame: false,
            resizable: false,
            maximizable: false,
            minimizable: false,
            backgroundColor: "#1e1e1e",
            icon: nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")),
            webPreferences: {
                preload: path.join(__dirname, "preload", "authorize.js"),
                contextIsolation: true,
                nodeIntegration: false,
                enableRemoteModule: false,
                sandbox: true,
                v8CacheOptions: "code",
                disableBlinkFeatures: "Auxclick",
                backgroundThrottling: false
            }
        });

        glob.windows.authorize.webContents.on("context-menu", (event, params) => {
            const contextMenu = Menu.buildFromTemplate([
                ...(params.editFlags.canCopy ? [ { role: "copy" } ] : [ ]),
                ...(params.editFlags.canCut ? [ { role: "cut" } ] : [ ]),
                ...(params.editFlags.canPaste ? [ { role: "paste" } ] : [ ]),
                { type: "separator" },
                { role: "selectAll" },
                ...(__dev__ ? [
                    { type: "separator" },
                    {
                        label: "Inspect Element",
                        click: () => {
                            glob.windows.authorize.webContents.inspectElement(params.x, params.y);
                        }
                    }
                ] : [ ])
            ]);
            contextMenu.popup(glob.windows.authorize, params.x, params.y);
        });

        glob.windows.authorize.loadFile(path.join(__dirname, "src", "authorize", "index.html"));
        glob.windows.authorize.setMenuBarVisibility(false);

        glob.windows.authorize.once("ready-to-show", () => {
            glob.windows.authorize.show();
            glob.windows.signin.webContents.send("signin-blur-window");
        });

        return glob.windows.authorize;
    }

    static translation(parent) {
        if (glob.quitting) return;

        if (glob.windows.translation)
            glob.windows.translation.close();

        glob.windows.translation = new BrowserWindow({
            parent: parent || null,
            autoHideMenuBar: true,
            titleBarStyle: "hidden",
            resizable: false,
            maximizable: false,
            minimizable: false,
            backgroundColor: "#1e1e1e",
            icon: nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")),
            webPreferences: {
                preload: path.join(__dirname, "preload", "translation.js"),
                contextIsolation: true,
                nodeIntegration: false,
                enableRemoteModule: false,
                sandbox: true,
                v8CacheOptions: "code",
                disableBlinkFeatures: "Auxclick",
                backgroundThrottling: false
            }
        });

        glob.windows.translation.loadFile(path.join(__dirname, "src", "translation", "index.html"));
        glob.windows.translation.setMenuBarVisibility(false);

        glob.windows.translation.webContents.on("context-menu", (event, params) => {
            const contextMenu = Menu.buildFromTemplate([
                ...(params.editFlags.canCopy ? [ { role: "copy" } ] : [ ]),
                ...(params.editFlags.canCut ? [ { role: "cut" } ] : [ ]),
                ...(params.editFlags.canPaste ? [ { role: "paste" } ] : [ ]),
                { type: "separator" },
                { role: "selectAll" },
                ...(__dev__ ? [
                    { type: "separator" },
                    {
                        label: "Inspect Element",
                        click: () => {
                            glob.windows.translation.webContents.inspectElement(params.x, params.y);
                        }
                    }
                ] : [ ])
            ]);
            contextMenu.popup(glob.windows.translation, params.x, params.y);
        });

        glob.windows.translation.once("closed", () => {
            glob.windows.translation = null;
        });

        return glob.windows.translation;
    }
}

class Popup {
    static windows = new Map();
    static lastTabs = [ ];

    static closeAll() {
        for (const popup of Popup.windows.values())
            if (!popup.isDestroyed())
                popup.close();
        Popup.windows.clear();
    }

    static create(url, { isPopup = false } = { }) {
        const id = generateRandomUUID();
        const { width, height } = screen.getPrimaryDisplay().workAreaSize;

        const popup = new BrowserWindow({
            parent: isPopup ? glob.windows.main : undefined,
            width: Math.floor(width * (isPopup ? .6 : .8)),
            height: Math.floor(height * (isPopup ? .6 : .8)),
            frame: isPopup ? true : false,
            autoHideMenuBar: isPopup,
            resizable: isPopup ? true : false,
            maximizable: isPopup ? true : false,
            minimizable: isPopup ? true : false,
            backgroundColor: "#1e1e1e",
            icon: nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png")),
            webPreferences: {
                preload: path.join(__dirname, "preload", "browser.js"),
                contextIsolation: true,
                nodeIntegration: false,
                enableRemoteModule: false,
                webviewTag: true,
                sandbox: false,
                v8CacheOptions: "code",
                disableBlinkFeatures: "Auxclick",
                backgroundThrottling: false
            }
        });
        Popup.windows.set(id, popup);

        if (isPopup)
            popup.removeMenu();

        popup.webContents.on("did-attach-webview", (event, webContents) => {
            webContents.setBackgroundThrottling(false);

            if (isPopup) {
                webContents.on("page-title-updated", (e, title) => {
                    if (!popup.isDestroyed())
                        popup.setTitle(title);
                });
                webContents.on("page-favicon-updated", async (e, favicons) => {
                    if (!popup.isDestroyed() && favicons?.length > 0) {
                        try {
                            const response = await net.fetch(favicons[0]);
                            const buffer = Buffer.from(await response.arrayBuffer());
                            const img = nativeImage.createFromBuffer(buffer);
                            if (!img.isEmpty() && !popup.isDestroyed())
                                popup.setIcon(img);
                        } catch { }
                    }
                });
            }

            webContents.on("context-menu", (e, params) => {
                if (!params.linkURL && params.selectionText)
                    try {
                        params.linkURL = new URL(params.selectionText).href;
                        params.linkText = params.selectionText;
                    } catch { }

                const contextMenu = Menu.buildFromTemplate([
                    ...(params.editFlags.canCopy ? [ { role: "copy" } ] : [ ]),
                    ...(params.editFlags.canCut ? [ { role: "cut" } ] : [ ]),
                    ...(params.editFlags.canPaste ? [ { role: "paste" } ] : [ ]),
                    { type: "separator" },
                    { role: "selectAll" },
                    ...(params.linkURL ? [
                        { type: "separator" },
                        {
                            label: "Copy Link Address",
                            click: () => clipboard.writeText(params.linkURL)
                        },
                        {
                            label: "Open Link in New Tab",
                            click: () => glob.windows.main.webContents.send("open-url", params.linkURL)
                        },
                        {
                            label: "Open Link in External Browser",
                            click: () => Security.openExternal(params.linkURL)
                        },
                    ] : [ ]),
                    ...(params.selectionText ? [
                        { type: "separator" },
                        {
                            label: "Translate",
                            click: async () => {
                                BuildWindow.translation(popup);
                                const result = await Translator.translate(glob, params.selectionText);
                                if (result && glob.windows.translation)
                                    glob.windows.translation.webContents.send("set-translation", {
                                        before: params.selectionText,
                                        after: result.text,
                                        language: result.language,
                                        target: result.target
                                    });
                                else
                                    dialog.showErrorBox("Translation Error", "An error occurred while translating the selected text.");
                            }
                        }
                    ] : [ ]),
                    ...(__dev__ ? [
                        { type: "separator" },
                        {
                            label: "Inspect Element",
                            click: () => popup.webContents.inspectElement(params.x, params.y)
                        }
                    ] : [ ])
                ]);
                contextMenu.popup();
            });
        });
        popup.webContents.on("context-menu", (e, params) => {
            const contextMenu = Menu.buildFromTemplate([
                ...(params.editFlags.canCopy ? [ { role: "copy" } ] : [ ]),
                ...(params.editFlags.canCut ? [ { role: "cut" } ] : [ ]),
                ...(params.editFlags.canPaste ? [ { role: "paste" } ] : [ ]),
                { type: "separator" },
                { role: "selectAll" },
                ...(params.linkURL ? [
                    { type: "separator" },
                    { role: "copyLinkAddress" },
                    {
                        label: "Open Link in New Tab",
                        click: () => popup.webContents.send("open-link-in-new-tab", params.linkURL)
                    },
                    {
                        label: "Open Link in Browser",
                        click: () => Security.openExternal(params.linkURL)
                    },
                ] : [ ]),
                ...(params.selectionText ? [
                    { type: "separator" },
                    {
                        label: "Translate",
                        click: async () => {
                            BuildWindow.translation(popup);
                            const result = await Translator.translate(glob, params.selectionText);
                            if (result && glob.windows.translation)
                                glob.windows.translation.webContents.send("set-translation", {
                                    before: params.selectionText,
                                    after: result.text,
                                    language: result.language,
                                    target: result.target
                                });
                            else
                                dialog.showErrorBox("Translation Error", "An error occurred while translating the selected text.");
                        }
                    }
                ] : [ ]),
                ...(__dev__ ? [
                    { type: "separator" },
                    {
                        label: "Inspect Element",
                        click: () => popup.webContents.inspectElement(params.x, params.y)
                    }
                ] : [ ])
            ]);
            contextMenu.popup(popup, params.x, params.y);
        });

        const browser = path.join(__dirname, "src", "browser", "index.html");
        popup.loadFile(browser, { query: { url: url, host: glob.server, ...(isPopup ? { popup: "true" } : { }) } });

        const attached = new Set();
        popup.webContents.on("did-attach-webview", (event, webContents) => {
            attached.add(webContents);
            webContents.on("destroyed", () => attached.delete(webContents));

            webContents.setWindowOpenHandler(({ url }) => {
                Popup.create(url, { isPopup: true });
                return { action: "deny" };
            });
        });

        popup.on("close", () => {
            if (!isPopup && !popup.webContents.isDestroyed()) {
                try {
                    popup.webContents.send("get-tab-urls");
                } catch (e) { }
            }

            for (const webContents of attached)
                if (!webContents.isDestroyed() && webContents.isDevToolsOpened())
                    webContents.closeDevTools();
            attached.clear();

            if (!popup.webContents.isDestroyed() && popup.webContents.isDevToolsOpened())
                popup.webContents.closeDevTools();
        });
        popup.on("closed", () => {
            Popup.windows.delete(id);
            if (glob.windows.main?.webContents && !glob.windows.main.isDestroyed()) {
                glob.windows.main.webContents.send("popup-closed", id);

                // On Windows, closing an owned child window can minimize the parent
                // and all sibling windows. Explicitly restore focus to prevent this.
                if (process.platform === "win32") {
                    const remaining = Array.from(Popup.windows.values()).find(p => !p.isDestroyed());
                    if (remaining)
                        remaining.focus();
                    else if (!glob.windows.main.isDestroyed())
                        glob.windows.main.focus();
                }
            }
        });

        return id;
    }
}

class NotificationHandler {
    static garbage = new Set();

    static send(options, url, force = false) {
        if (!glob.notifications && !force)
            return;

        if (Notification.isSupported()) {
            let icon = options.icon || nativeImage.createFromPath(path.join(__dirname, "assets", "icon.png"));
            if (!icon.isEmpty() && process.platform === "win32")
                icon = icon.resize({ width: 256, height: 256 });

            const notification = new Notification({ ...options, icon });
            NotificationHandler.garbage.add(notification);

            if (typeof url === "string")
                notification.on("click", () => {
                    if (glob.windows.main) {
                        if (glob.windows.main.isMinimized())
                            glob.windows.main.restore();
                        glob.windows.main.focus();
                        glob.windows.main.webContents.send("open-notification", url);
                    } else
                        Security.openExternal(url);
                });

            notification.on("close", () => NotificationHandler.garbage.delete(notification));

            notification.show();
            return notification;
        }
    }
}

// API
async function CreateAPI(username = null, api = true) {
    const active = username ?? glob.account?.username ?? null;
    if (active === null)
        return null;

    const oauth = glob.accounts[active];
    if (!oauth)
        return null;

    if (oauth.version !== MediaWikiOAuth2.CLIENT) {
        oauth.valid = false;
        if (glob.rememberAccounts)
            store.set("accounts", await Security.encryptAccounts(glob.accounts));

        return null;
    }

    const mw = new MediaWikiOAuth2(__userAgent__);
    mw.set(oauth.accessToken, oauth.refreshToken, new Date(oauth.expires));
    try {
        const { accessToken, refreshToken, expires } = await mw.refresh();
        oauth.accessToken = accessToken;
        oauth.refreshToken = refreshToken;
        oauth.expires = expires.toISOString();
        oauth.lastUsed = new Date().toISOString();
        oauth.valid = true;
        if (glob.rememberAccounts)
            store.set("accounts", await Security.encryptAccounts(glob.accounts));
    } catch (err) {
        oauth.valid = false;
        if (glob.rememberAccounts)
            store.set("accounts", await Security.encryptAccounts(glob.accounts));
        return null;
    }

    if (glob.mwapi && MediaWikiAPI.controller)
        MediaWikiAPI.controller.abort();

    if (!api)
        return null;

    glob.mwapi = new MediaWikiAPI(glob, mw, glob.server, active);

    return glob.mwapi;
}

// app setup
app.whenReady().then(async () => {
    await LoadConfig(__servers__.map(server => server.host).filter(host => Boolean(host)));

    try {
        const isUpdatedStart = process.argv.includes("--updated");
        if (isUpdatedStart) {
            Logger.info(`Starting WikiShield v${app.getVersion()} on ${process.platform} ${process.arch} (update restart)`);
            glob.updateInstalling = false;
            CloseUpdateSplashScreen();
        } else
            Logger.info(`Starting WikiShield v${app.getVersion()} on ${process.platform} ${process.arch}`);

        glob.accounts = await Security.decryptAccounts(store.get("accounts", { }));
        glob.account = glob.accounts[store.get("account", null)] ?? null;

        if (startupProtocolUrl) {
            const callbackUrl = startupProtocolUrl;
            startupProtocolUrl = null;

            try {
                const data = await MediaWikiOAuth2.completeAuthorizationCallback(callbackUrl);
                const oauth = new MediaWikiOAuth2(__userAgent__);
                oauth.set(data.accessToken, data.refreshToken, data.expires);

                const username = await MediaWikiAPI.getUsername(oauth, glob.server);
                glob.accounts[username] = {
                    username,
                    accessToken: data.accessToken,
                    refreshToken: data.refreshToken,
                    expires: data.expires.toISOString(),
                    valid: true,
                    lastUsed: new Date().toISOString(),
                    version: MediaWikiOAuth2.CLIENT
                };

                glob.account = glob.accounts[username];
                if (glob.rememberAccounts) {
                    store.set("account", username);
                    store.set("accounts", await Security.encryptAccounts(glob.accounts));
                }
            } catch (err) {
                Logger.error(`Failed to finish OAuth authorization from startup callback: ${err.stack || err}`);
                dialog.showErrorBox("Authorization failed", err?.message ?? "An unknown error occurred while finishing authorization.");
            }
        }
        startupInitializationComplete = true;

        const hasUpdateFile = fs.existsSync(path.join(process.resourcesPath, "app-update.yml"));
        if (!__dev__ && app.isPackaged && hasUpdateFile) {
            const update = () => autoUpdater
                .checkForUpdates()
                .catch(err => Logger.error(`Auto-updater initial check failed: ${err == null ? "unknown" : (err.stack || err).toString()}`));

            setTimeout(update, isUpdatedStart ? 5000 : 3000);
            setInterval(update, 10 * 60 * 1000);
        }

        ipcMain.on("open-external", (event, url) => Security.openExternal(url));

        ipcMain.handle("get-oauth-version", async () => MediaWikiOAuth2.CLIENT);
        ipcMain.handle("get-accounts", async () => [
            glob.rememberAccounts,
            Object.entries(glob.accounts).map(([ username, account ]) => ({
                username, valid: account.valid, lastUsed: account.lastUsed, version: account.version
            }))
        ]);
        ipcMain.on("set-remember-accounts", async (event, remember) => {
            glob.rememberAccounts = remember;
            store.set("rememberAccounts", remember);
            if (remember) {
                store.set("accounts", await Security.encryptAccounts(glob.accounts));
                if (glob.account)
                    store.set("account", glob.account.username);
            } else {
                store.delete("account");
                store.delete("accounts");
            }
        });

        ipcMain.on("signin", async (event, username) => {
            glob.account = glob.accounts[username];
            glob.account.lastUsed = new Date().toISOString();
            if (glob.rememberAccounts) {
                store.set("account", username);
                store.set("accounts", await Security.encryptAccounts(glob.accounts));
            }

            glob.windows.signin.close();
            glob.windows.signin = null;

            BuildWindow.main();
        });
        ipcMain.on("delete-account", async (event, username) => {
            delete glob.accounts[username];
            if (glob.rememberAccounts)
                store.set("accounts", await Security.encryptAccounts(glob.accounts));
        });

        ipcMain.handle("authorize", async () => {
            BuildWindow.authorize();

            glob.windows.authorize.once("closed", () => {
                glob.windows.authorize = null;

                if (glob.windows.signin && !glob.windows.signin.isDestroyed())
                    glob.windows.signin.webContents.send("signin-focus-window");
                else if (glob.account === null)
                    BuildWindow.signin();
            });
        });
        ipcMain.handle("handle-authorization", async () => {
            try {
                const oauth = new MediaWikiOAuth2(__userAgent__);

                const controller = new AbortController();
                glob.windows.authorize.once("closed", () => controller.abort());

                const data = await oauth.authorize(glob, controller.signal);

                const username = await MediaWikiAPI.getUsername(oauth, glob.server);
                glob.accounts[username] = {
                    username,
                    accessToken: data.accessToken,
                    refreshToken: data.refreshToken,
                    expires: data.expires.toISOString(),
                    valid: true,
                    lastUsed: new Date().toISOString(),
                    version: MediaWikiOAuth2.CLIENT
                };

                glob.account = glob.accounts[username];
                if (glob.rememberAccounts) {
                    store.set("account", username);
                    store.set("accounts", await Security.encryptAccounts(glob.accounts));
                }

                glob.windows.signin.close();
                glob.windows.signin = null;

                BuildWindow.main();
            } catch (err) {
                glob.windows.authorize.close();
                glob.windows.authorize = null;

                if (glob.windows.signin && !glob.windows.signin.isDestroyed())
                    glob.windows.signin.webContents.send("authorization-failed", err?.message ?? "An unknown error occurred during authorization.");
                else
                    BuildWindow.signin();

                return;
            }
        });

        ipcMain.on("copy-to-clipboard", (event, text) => clipboard.writeText(text));

        ipcMain.on("log", (event, message, level) => Logger[level ?? "info"]?.(message));
        ipcMain.on("error", (event, message, detail) => dialog.showErrorBox(message, detail?.toString() ?? "No additional details provided."));
        ipcMain.handle("send-notification", async (event, options, url) => void(NotificationHandler.send(options, url)));
        ipcMain.on("local-storage", (event, action, key, value) => {
            switch (action) {
                case "get": event.returnValue = store.get(key); break;
                case "set": event.returnValue = store.set(key, value); break;
                case "delete": event.returnValue = store.delete(key); break;
                default: throw new Error("Invalid local storage action");
            }
        });

        ipcMain.on("menu-enabler", (event, options) => { UpdateMenu(options); });
        ipcMain.on("set-badge-count", async(event, count) => {
            switch (process.platform) {
                case "win32": {
                    if (!glob.windows.main)
                        return;

                    try {
                        const icon = await CreateBadgeIcon(glob.windows.main, count);
                        if (!glob.windows.main)
                            return;

                        if (!icon?.isEmpty())
                            glob.windows.main.setOverlayIcon(icon, `You have ${count} unread notifications`);
                        else
                            glob.windows.main.setOverlayIcon(null, "");
                    } catch (err) {
                        Logger.error(`Failed to set badge count on Windows: ${err.stack || err}`);
                        glob.windows.main.setOverlayIcon(null, "");
                    }
                } break;
                case "darwin": {
                    let text = "";
                    if (count > 0) text = count > 99 ? "99+" : count.toString();
                    app.dock.setBadge(text);
                } break;
                default: {
                    let text = "";
                    if (count > 0) text = count > 99 ? "99+" : count.toString();
                    app.setBadgeCount(text);
                } break;
            }
        });

        ipcMain.handle("mwapi-loader", async event => {
            const username = glob.account?.username ?? null;
            if (username === null) {
                if (glob.windows.main)
                    glob.windows.main.close();

                BuildWindow.signin();
                return;
            }

            try {
                if (await CreateAPI(username)) {
                    if (glob.windows.main)
                        glob.windows.main.webContents.send("mwapi-loaded", glob.server, username, __dev__);
                } else {
                    if (glob.windows.main)
                        glob.windows.main.close();

                    BuildWindow.signin();
                    return;
                }

            } catch (err) {
                Logger.error(`Failed to create MediaWikiAPI for ${username ?? glob.account?.username ?? "unknown"}: ${err.stack || err}`);
                throw err;
            }
        });
        ipcMain.handle("mwapi", async (event, method, ...args) => {
            try {
                return await glob.mwapi[method](...args);
            } catch (err) {
                Logger.error(`MediaWikiAPI method ${method} failed: ${err.stack || err}`);
                throw err;
            }
        });

        { // save account
            const promises = [ ];
            ipcMain.on("save-account", async (event, username, data) => {
                const promise = (async () => {
                    try {
                        const result = await glob.mwapi.postWithToken({ action: "options", optionname: "userjs-wikishield-storage", optionvalue: data });
                        if (result?.options !== "success")
                            Logger.error(`Failed to save account data for ${username}: unexpected API response`);
                    } catch (err) { Logger.error(`Failed to save account data for ${username}: ${err.stack || err}`); }
                })();
                promises.push(promise);
                promise.finally(() => {
                    const index = promises.indexOf(promise);
                    if (index !== -1)
                        promises.splice(index, 1);
                });
            });
            app.on("before-quit", async event => {
                glob.quitting = true;

                if (quittingAfterRPCShutdown)
                    return;

                const pending = [ ];

                if (promises.length > 0)
                    pending.push(Promise.allSettled(promises));

                if (RPC)
                    pending.push(disableDiscordRPC());

                if (pending.length === 0)
                    return;

                event.preventDefault();

                await Promise.allSettled(pending);
                quittingAfterRPCShutdown = true;
                app.exit(0);
            });
        }

        { // disabler
            let disabled = false;
            ipcMain.on("disable-app", (event, title, message) => {
                if (disabled)
                    return;
                disabled = true;

                dialog.showErrorBox(title, message);

                glob.quitting = true;
                app.quit();
            })
        }

        ipcMain.on("tab-urls-reply", (event, urls) => {
            if (Array.isArray(urls) && urls.length > 0)
                Popup.lastTabs = urls;
        });

        ipcMain.on("close-popup", async (event, id) => {
            const popup = Popup.windows.get(id);
            if (popup && !popup.isDestroyed())
                popup.close();
        });
        ipcMain.handle("open-in-browser", async (event, url) => {
            if (Popup.windows.size > 0) {
                const first = Popup.windows.values().next().value;
                if (first && !first.isDestroyed()) {
                    first.webContents.send("open-link-in-new-tab", url);
                    first.focus();
                    return;
                }
            }

            return Popup.create(url);
        });

        ipcMain.on("close-signin-window", () => {
            if (glob.windows.signin) {
                glob.windows.signin.close();
                glob.windows.signin = null;
            }
        });
        ipcMain.on("close-authorization-window", () => {
            if (glob.windows.authorize) {
                glob.windows.authorize.close();
                glob.windows.authorize = null;
            }
        });
        ipcMain.on("close-translation-window", () => {
            if (glob.windows.translation) {
                glob.windows.translation.close();
                glob.windows.translation = null;
            }
        });
        ipcMain.on("close-browser-window", (event) => {
            const senderWindow = BrowserWindow.fromWebContents(event.sender);
            if (senderWindow && !senderWindow.isDestroyed())
                senderWindow.close();
        });

        BuildTray();

        if (glob.updateInstalling) {
            ShowUpdateSplashScreen();
            const updateTimeout = setTimeout(() => {
                Logger.warn("Update splash timeout after 30s, attempting to proceed");
                glob.updateInstalling = false;
                CloseUpdateSplashScreen();
                BuildWindow.main();
            }, 30000);

            const updateCheckInterval = setInterval(() => {
                if (!updateInstallCheck()) {
                    Logger.info("Update installation completed");

                    clearTimeout(updateTimeout);
                    clearInterval(updateCheckInterval);

                    glob.updateInstalling = false;

                    CloseUpdateSplashScreen();
                    BuildWindow.main();
                }
            }, 1000);
        } else
            BuildWindow.main();
    } catch (err) {
        Logger.error(`Failed to initialize app: ${err.stack || err}`);
        dialog.showErrorBox("Initialization Error", `An error occurred while initializing the app:\n\n${err.stack || err}`);
        app.quit();
    }
}).catch(err => {
    Logger.error(`Failed to initialize app: ${err.stack || err}`);
    dialog.showErrorBox("Initialization Error", `An error occurred while initializing the app:\n\n${err.stack || err}`);
    app.quit();
});

app.on("window-all-closed", () => {
    CloseUpdateSplashScreen();
    if (!glob.quitting)
        app.quit();
});

app.on("activate", () => {
    const windows = BrowserWindow.getAllWindows();
    if (windows.length === 0)
        BuildWindow.main();
    else {
      const win = windows[0];
      if (win.isMinimized())
        win.restore()
      win.show()
    }
});