export const SCENE_LIVE_HTML = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
    <title>AGY WebWallGL Live Stage</title>
    <style>
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: transparent;
        user-select: none;
        -webkit-user-select: none;
      }
      #wp {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        overflow: hidden;
        background: transparent;
      }
      #wp canvas {
        display: block;
        width: 100%;
        height: 100%;
      }
    </style>
    <script src="../engine/webwallgl.global.min.js"></script>
  </head>
  <body>
    <div id="wp"></div>
    <script src="./renderer.js"></script>
  </body>
</html>
`;

export const SCENE_LIVE_RENDERER_JS = `(function () {
  'use strict';

  function postParent(payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(Object.assign({ __agyWeScene: 1 }, payload), '*');
      }
    } catch (_) {}
  }

  if (!window.WebWallGL || typeof window.WebWallGL.createScene !== 'function') {
    postParent({ type: 'we:error', message: 'WebWallGL engine script failed to load' });
    return;
  }

  var params = new URLSearchParams(location.search);
  var token = params.get('token') || '';
  if (!token || !/^[a-zA-Z0-9_-]+$/.test(token)) {
    postParent({ type: 'we:error', message: 'Invalid scene token' });
    return;
  }

  var FITS = { cover: 1, contain: 1, stretch: 1 };
  var TRUSTS = { off: 1, isolated: 1, trusted: 1 };
  var fit = FITS[params.get('fit')] ? params.get('fit') : 'cover';
  var fps = Math.max(10, Math.min(60, Number(params.get('fps')) || 30));
  var volume = Math.max(0, Math.min(1, Number(params.get('volume')) || 0));
  var scriptTrust = TRUSTS[params.get('scriptTrust')] ? params.get('scriptTrust') : 'trusted';
  var renderDprRaw = Number(params.get('renderDpr'));
  var renderDpr = Number.isFinite(renderDprRaw) && renderDprRaw > 0 ? renderDprRaw : 0;
  var vidScaleRaw = Number(params.get('vidscale'));
  var videoTexScale = Number.isFinite(vidScaleRaw) && vidScaleRaw > 0 ? vidScaleRaw : 0;
  var autoQuality = params.get('autoq') !== '0';
  var antiAliasing = params.get('aa') === 'fxaa' ? 'fxaa' : 'off';

  var initialProps = {};
  try {
    var rawProps = params.get('props');
    if (rawProps) {
      var parsed = JSON.parse(rawProps);
      if (parsed && typeof parsed === 'object') initialProps = parsed;
    }
  } catch (_) {}
  var activeInitialProps = initialProps;
  var propsAppliedGen = 0;

  var host = document.getElementById('wp');
  var readySignaled = false;
  var failed = false;
  var destroyed = false;
  var loadGen = 1;
  var inst = null;
  var resizeObserver = null;
  var resizeRaf = 0;
  var statsTimer = null;

  function checkDataUrlLuminance(dataUrl, cb) {
    var img = new Image();
    img.onload = function () {
      try {
        var probe = document.createElement('canvas');
        probe.width = 64;
        probe.height = 36;
        var ctx = probe.getContext('2d', { willReadFrequently: true });
        if (!ctx) { cb({ ok: true }); return; }
        ctx.drawImage(img, 0, 0, 64, 36);
        var data = ctx.getImageData(0, 0, 64, 36).data;
        var count = 64 * 36;
        var sum = 0;
        var sumSq = 0;
        for (var i = 0; i < data.length; i += 4) {
          var lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
          sum += lum;
          sumSq += lum * lum;
        }
        var avg = sum / count;
        var std = Math.sqrt(Math.max(0, sumSq / count - avg * avg));
        if (avg < 0.015) { cb({ ok: false, reason: 'Black frame (L_avg=' + avg.toFixed(3) + ')' }); return; }
        if (std < 0.005) { cb({ ok: false, reason: 'Flat frame (L_std=' + std.toFixed(4) + ')' }); return; }
        cb({ ok: true, avg: avg, std: std });
      } catch (_) {
        cb({ ok: true });
      }
    };
    img.onerror = function () { cb({ ok: true }); };
    img.src = dataUrl;
  }

  function destroyEngine() {
    if (destroyed) return;
    destroyed = true;
    loadGen += 1;
    failed = true;
    if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
    if (resizeRaf) { cancelAnimationFrame(resizeRaf); resizeRaf = 0; }
    if (resizeObserver) {
      try { resizeObserver.disconnect(); } catch (_) {}
      resizeObserver = null;
    }
    var oldInst = inst;
    inst = null;
    var canvas = null;
    try {
      canvas = (oldInst && oldInst.canvas) || (host && host.querySelector('canvas'));
    } catch (_) {}
    if (oldInst) {
      try { oldInst.destroy({ releasePkgCache: true }); } catch (_) {}
    }
    if (canvas) {
      try {
        var gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        var ext = gl && gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
      } catch (_) {}
    }
  }

  function waitForViewport(cb) {
    var tries = 0;
    function tick() {
      if (destroyed) return;
      tries += 1;
      var w = (host && host.clientWidth) || window.innerWidth || 0;
      var h = (host && host.clientHeight) || window.innerHeight || 0;
      if ((w > 16 && h > 16) || tries >= 120) {
        cb();
        return;
      }
      requestAnimationFrame(tick);
    }
    tick();
  }

  var api = window.WebWallGL;
  var source = api.httpSource('../scene-files/' + encodeURIComponent(token));
  var verifyStarted = false;

  function signalReady(info, gen) {
    if (destroyed || (gen !== undefined && gen !== loadGen)) return;
    if (failed || readySignaled || !inst) return;
    readySignaled = true;
    var scInfo = info || inst.info || {};
    var w = scInfo.width || (inst.canvas && inst.canvas.width) || 1920;
    var h = scInfo.height || (inst.canvas && inst.canvas.height) || 1080;
    postParent({
      type: 'we:ready',
      width: w,
      height: h,
      layerCount: scInfo.layerCount || 0,
      stats: inst.stats || null,
    });
  }

  function applyInitialPropsForGen(gen) {
    if (destroyed || !inst || gen !== loadGen || propsAppliedGen === gen) return;
    propsAppliedGen = gen;
    if (activeInitialProps && Object.keys(activeInitialProps).length) {
      try { inst.setProperties(activeInitialProps); } catch (_) {}
    }
  }

  function startFrameVerification(info, gen) {
    if (destroyed || (gen !== undefined && gen !== loadGen)) return;
    if (failed || !inst) return;
    applyInitialPropsForGen(loadGen);
    if (readySignaled || verifyStarted) return;
    verifyStarted = true;
    var curGen = loadGen;
    if (typeof inst.captureAsync !== 'function') {
      signalReady(info, curGen);
      return;
    }
    var attempts = 0;
    function attempt() {
      if (destroyed || curGen !== loadGen || failed || readySignaled || !inst) return;
      attempts += 1;
      inst.captureAsync(128).then(function (dataUrl) {
        if (destroyed || curGen !== loadGen || failed || readySignaled) return;
        if (!dataUrl) {
          if (attempts >= 4) { signalReady(info, curGen); return; }
          setTimeout(attempt, 350);
          return;
        }
        checkDataUrlLuminance(dataUrl, function (res) {
          if (destroyed || curGen !== loadGen || failed || readySignaled) return;
          if (res.ok) {
            signalReady(info, curGen);
          } else if (attempts >= 5) {
            failed = true;
            postParent({ type: 'we:error', message: 'Luminance gate rejected: ' + (res.reason || 'blank') });
          } else {
            setTimeout(attempt, 450);
          }
        });
      }).catch(function () {
        if (!destroyed && curGen === loadGen && !failed && !readySignaled) signalReady(info, curGen);
      });
    }
    setTimeout(attempt, 220);
  }

  function loadTokenScene(nextToken, nextOpts) {
    if (destroyed || !inst) return;
    if (!nextToken || !/^[a-zA-Z0-9_-]+$/.test(nextToken)) {
      failed = true;
      postParent({ type: 'we:error', message: 'Invalid scene token' });
      return;
    }
    token = nextToken;
    loadGen += 1;
    var curGen = loadGen;
    readySignaled = false;
    failed = false;
    verifyStarted = false;
    activeInitialProps = (nextOpts && nextOpts.properties && typeof nextOpts.properties === 'object') ? nextOpts.properties : {};
    if (nextOpts) {
      try {
        if (nextOpts.fit && FITS[nextOpts.fit]) {
          fit = nextOpts.fit;
          inst.setFit(fit);
        }
        if (nextOpts.fps !== undefined) inst.setFps(Math.max(10, Math.min(60, Number(nextOpts.fps) || 30)));
        if (nextOpts.volume !== undefined) inst.setVolume(Math.max(0, Math.min(1, Number(nextOpts.volume) || 0)));
      } catch (_) {}
    }
    var nextSource = api.httpSource('../scene-files/' + encodeURIComponent(nextToken));
    inst.load(nextSource).then(function () {
      if (destroyed || curGen !== loadGen) return;
      applyInitialPropsForGen(curGen);
      startFrameVerification(inst.info, curGen);
    }).catch(function (err) {
      if (destroyed || curGen !== loadGen || failed) return;
      failed = true;
      postParent({ type: 'we:error', message: (err && err.message) ? err.message : String(err) });
    });
  }

  function bootScene() {
    if (destroyed) return;
    var opts = {
      fit: fit,
      fps: fps,
      volume: volume,
      renderDpr: renderDpr,
      videoTexScale: videoTexScale,
      autoQuality: autoQuality,
      autoplay: true,
      autoRecover: false,
      scriptTrust: scriptTrust,
      properties: initialProps,
      mountTimeoutMs: 0,
      onDiagnostic: function (msg, level) {
        try {
          fetch('../diag', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: token, level: level || 'info', message: String(msg || '').slice(0, 300) }),
          }).catch(function () {});
        } catch (_) {}
        if (level === 'error') {
          postParent({ type: 'we:diag', level: level, message: String(msg || '').slice(0, 300) });
        }
      },
      onError: function (err) {
        if (destroyed || failed) return;
        failed = true;
        postParent({ type: 'we:error', message: (err && err.message) ? err.message : String(err) });
      },
      onReady: function (info) {
        startFrameVerification(info, loadGen);
      },
    };
    if (antiAliasing !== 'off') {
      opts.quality = { antiAliasing: antiAliasing };
    }

    inst = api.createScene(host, opts);
    inst.on('ready', function (info) {
      startFrameVerification(info, loadGen);
    });

    if (typeof ResizeObserver === 'function' && host) {
      resizeObserver = new ResizeObserver(function () {
        if (destroyed || !inst || resizeRaf) return;
        resizeRaf = requestAnimationFrame(function () {
          resizeRaf = 0;
          if (!destroyed && inst) {
            try { inst.setFit(fit); } catch (_) {}
          }
        });
      });
      resizeObserver.observe(host);
    }

    var bootGen = loadGen;
    inst.load(source).then(function () {
      if (destroyed || loadGen !== bootGen) return;
      applyInitialPropsForGen(bootGen);
      startFrameVerification(inst.info, bootGen);
    }).catch(function (err) {
      if (destroyed || loadGen !== bootGen || failed) return;
      failed = true;
      postParent({ type: 'we:error', message: (err && err.message) ? err.message : String(err) });
    });

    statsTimer = setInterval(function () {
      if (destroyed || !readySignaled || failed || !inst) return;
      try {
        var st = inst.stats || {};
        postParent({
          type: 'we:stats',
          fps: st.fps || 0,
          running: Boolean(st.running),
          firstFrameMs: st.firstFrameMs || 0,
          ts: Date.now(),
        });
      } catch (_) {}
    }, 3000);
  }

  window.addEventListener('message', function (ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'we:destroy') {
      destroyEngine();
      return;
    }
    if (destroyed || !inst) return;
    try {
      if (msg.type === 'we:load' && msg.token) {
        loadTokenScene(msg.token, msg);
      } else if (msg.type === 'we:set-fit' && FITS[msg.fit]) {
        fit = msg.fit;
        inst.setFit(fit);
      } else if (msg.type === 'we:set-fps') {
        var nextFps = Math.max(10, Math.min(60, Number(msg.fps) || 30));
        inst.setFps(nextFps);
      } else if (msg.type === 'we:set-volume') {
        inst.setVolume(Math.max(0, Math.min(1, Number(msg.volume) || 0)));
      } else if (msg.type === 'we:pause') {
        if (msg.paused) inst.pause();
        else inst.resume();
      } else if (msg.type === 'we:props' && msg.properties && typeof msg.properties === 'object') {
        activeInitialProps = Object.assign({}, activeInitialProps || {}, msg.properties);
        inst.setProperties(msg.properties);
      } else if (msg.type === 'we:pointer') {
        inst.pushPointer(Number(msg.u) || 0, Number(msg.v) || 0, Number(msg.buttons) || 0);
      } else if (msg.type === 'we:pointer-leave') {
        inst.pointerLeave();
      } else if (msg.type === 'we:capture' && typeof inst.captureAsync === 'function') {
        var reqId = msg.requestId || '';
        var isAuto = Boolean(msg.auto);
        var maxDim = Math.max(256, Math.min(1920, Number(msg.maxDim) || 1280));
        inst.captureAsync(maxDim).then(function (dataUrl) {
          if (destroyed || !dataUrl) return;
          postParent({ type: 'we:captured', requestId: reqId, auto: isAuto, dataUrl: dataUrl });
        }).catch(function () {});
      }
    } catch (_) {}
  });

  window.addEventListener('pagehide', destroyEngine);

  waitForViewport(bootScene);
})();
`;
