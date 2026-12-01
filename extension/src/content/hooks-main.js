// MAIN world, document_start, all frames.
// Wraps the permission-related APIs, records each call (and whether the user had just
// clicked), then calls the original so the page behaves exactly as before.
// It also records whether the call succeeded, so the report can separate
// "requested" from "actually used". Everything is wrapped in try/catch: a failure here
// must never break the page.
//
// Security note: this script shares the page's JavaScript world, so the page can see the
// wrappers and can forge or suppress these messages. The collector treats them as
// untrusted evidence (see docs/SECURITY_ANALYSIS.md, threat T1).
(() => {
  const TAG = 'permissionspy';
  const post = (msg) => {
    try {
      window.postMessage({ source: TAG, v: 1, t: Math.round(performance.now()), ...msg }, '*');
    } catch {}
  };
  const gesture = () => navigator.userActivation?.isActive ?? null;

  // Replace obj[name] with a thin pass-through wrapper.
  const wrap = (obj, name, makeWrapper) => {
    try {
      const orig = obj?.[name];
      if (typeof orig !== 'function') return;
      const wrapped = makeWrapper(orig);
      // Keep the visible name/length close to the original (reduces breakage, not detection).
      Object.defineProperty(wrapped, 'name', { value: orig.name });
      Object.defineProperty(wrapped, 'length', { value: orig.length });
      obj[name] = wrapped;
    } catch {}
  };

  // Geolocation: getCurrentPosition / watchPosition(success, error, options)
  for (const method of ['getCurrentPosition', 'watchPosition']) {
    wrap(globalThis.Geolocation?.prototype, method, (orig) => function (success, ...rest) {
      try { post({ kind: 'request', api: 'geolocation', gesture: gesture() }); } catch {}
      let cb = success;
      try {
        if (typeof success === 'function') {
          let reported = false;
          cb = function (...a) {
            if (!reported) { reported = true; post({ kind: 'result', api: 'geolocation', ok: true }); }
            return success.apply(this, a);
          };
        }
      } catch {}
      return orig.call(this, cb, ...rest);
    });
  }

  // Camera / microphone: MediaDevices.prototype.getUserMedia(constraints) -> Promise<MediaStream>
  wrap(globalThis.MediaDevices?.prototype, 'getUserMedia', (orig) => function (constraints, ...rest) {
    const audio = !!constraints?.audio, video = !!constraints?.video;
    try { post({ kind: 'request', api: 'getUserMedia', audio, video, gesture: gesture() }); } catch {}
    const p = orig.call(this, constraints, ...rest);
    try {
      // Side branch only: the page still receives the original promise, unchanged.
      Promise.resolve(p).then(
        () => post({ kind: 'result', api: 'getUserMedia', audio, video, ok: true }),
        () => post({ kind: 'result', api: 'getUserMedia', audio, video, ok: false }),
      );
    } catch {}
    return p;
  });

  // Notifications: Notification.requestPermission([callback]) -> Promise<state>
  if (globalThis.Notification) {
    wrap(globalThis.Notification, 'requestPermission', (orig) => function (...args) {
      try { post({ kind: 'request', api: 'notifications', gesture: gesture() }); } catch {}
      const p = orig.apply(this, args);
      try {
        if (p && typeof p.then === 'function')
          p.then((state) => post({ kind: 'result', api: 'notifications', ok: state === 'granted' }), () => {});
      } catch {}
      return p;
    });
  }
})();
