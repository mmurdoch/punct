(function () {
  "use strict";

  const Storage = window.PunctStorage;
  let running = Promise.resolve();

  function replay(input) {
    return new Promise(function (resolve, reject) {
      const worker = new Worker("decision-replay-worker.js");
      function finish(error, result) {
        worker.terminate();
        if (error) reject(error);
        else resolve(result);
      }
      worker.onmessage = function (event) {
        if (event.data.error) finish(new Error(event.data.error));
        else finish(null, event.data.result);
      };
      worker.onerror = function (event) {
        event.preventDefault();
        finish(new Error(event.message || "The replay stopped unexpectedly."));
      };
      worker.postMessage(input);
    });
  }

  // Moves played in this browser only repeat exactly here, so the server asks for these replays.
  window.PunctReplay = {
    run: function (id) {
      const path = "/feedback/" + encodeURIComponent(id) + "/replay";
      const next = running.catch(function () {}).then(async function () {
        const input = await Storage.request(path);
        const decision = await replay(input);
        await Storage.request(path, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: input.key, decision: decision })
        });
      });
      running = next;
      return next;
    }
  };
})();
