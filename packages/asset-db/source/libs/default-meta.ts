'use strict';

const defaultMeta: Record<string, Record<string, any>> = {};

export function setDefaultUserData(name: string, userData: any) {
    defaultMeta[name] = userData;
}

export function fillUserData(name: string, userData: any, defaults = defaultMeta) {
    const defaultUserData = defaults[name];
    if (!defaultUserData) {
        return;
    }

    for (let key in defaultUserData) {
        if (!(key in userData)) {
            const value = defaultUserData[key];
            // Importers and per-asset edits can mutate nested metadata.
            userData[key] = value !== null && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
        }
    }
}
