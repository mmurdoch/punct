(function (root) {
  "use strict";

  const RECORDS_KEY = "punct.standard.game-records.v1";
  const TOURNAMENTS_KEY = "punct.standard.ai-tournaments.v1";
  const API_ROOT = root.location.protocol === "file:"
    ? "http://127.0.0.1:4173/api"
    : "/api";

  async function request(path, options) {
    let response;
    try {
      response = await root.fetch(API_ROOT + path, options);
    } catch (error) {
      throw new Error("Cannot reach the local PÜNCT server. Start it with `node server.js`.");
    }
    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error("The local server returned an invalid response.");
    }
    if (!response.ok) throw new Error(data.error || "The local server request failed.");
    return data;
  }

  function readLegacyArray(key) {
    const stored = root.localStorage.getItem(key);
    if (!stored) return [];
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) {
      throw new Error("Legacy browser data for " + key + " has an unsupported format.");
    }
    return parsed;
  }

  function fingerprint(value) {
    const text = JSON.stringify(value);
    let first = 2166136261;
    let second = 2246822519;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      first = Math.imul(first ^ code, 16777619) >>> 0;
      second = Math.imul(second ^ code, 3266489917) >>> 0;
    }
    return text.length.toString(36) + "-" + first.toString(36) + "-" + second.toString(36);
  }

  async function migrateLegacyStorage() {
    const records = readLegacyArray(RECORDS_KEY);
    const tournaments = readLegacyArray(TOURNAMENTS_KEY);
    if (!records.length && !tournaments.length) return { imported: false };
    const source = "browser-local-v1-" + fingerprint([records, tournaments]);
    return request("/legacy-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: source,
        records: records,
        tournaments: tournaments
      })
    });
  }

  root.PunctStorage = {
    request: request,
    migrateLegacyStorage: migrateLegacyStorage,
    saveRecord: function (record) {
      return request("/records", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ record: record })
      });
    },
    interruptRecord: function (id) {
      return request("/records/" + encodeURIComponent(id) + "/interrupt", { method: "POST" });
    }
  };
})(window);
