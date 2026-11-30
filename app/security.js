const { exec } = require('child_process');
const { shell } = require('electron/common');
const { safeStorage } = require('electron/main');

class Security {
    static openExternal(url = "about:blank") {
        if (url === "about:blank")
            switch (process.platform) {
                case "win32": return exec("start https://");
                case "darwin": return exec("open https://");
                default: return exec("xdg-open https://");
            }

        const protocol = new URL(url).protocol;
        const protocols = [ "http:", "https:", "mailto:", "wikishield:", "tel", "file:" ]; // yes, we allow file: protocol because malware would already need to be downloaded to exploit that
        if (protocols.includes(protocol))
            return shell.openExternal(url);
        else
            console.error(`Blocked attempt to open external URL with unsupported protocol: ${url}`);
    }

    static async encrypt(data) {
        data ??= "";
        return (await safeStorage.isAsyncEncryptionAvailable())
            ? safeStorage.encryptStringAsync(data)
            : data;
    }

    static async decrypt(data) {
        if (!(await safeStorage.isAsyncEncryptionAvailable())) return data;
        const res = await safeStorage.decryptStringAsync(Buffer.from(data.data));
        return typeof res === "string" ? res : res.result;
    }

    static async encryptAccounts(accounts) {
        const entries = await Promise.all(
            Object.entries(accounts).map(async ([ username, data ]) => [
                username,
                {
                    ...data,
                    accessToken: undefined,
                    refreshToken: await Security.encrypt(data.refreshToken),
                },
            ])
        );
        return Object.fromEntries(entries);
    }
    static async decryptAccounts(accounts) {
        const entries = await Promise.all(
            Object.entries(accounts).map(async ([ username, data ]) => [
                username,
                {
                    ...data,
                    accessToken: undefined,
                    refreshToken: data.refreshToken
                        ? await Security.decrypt(data.refreshToken)
                        : undefined,
                },
            ])
        );
        return Object.fromEntries(entries);
    }
}

module.exports = { Security };