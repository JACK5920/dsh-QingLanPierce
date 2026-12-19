window.__ModuleLoader__.load({
  id: "dsh-QingLanPierce",
  factory(require) {
    var React = require("react");
    var h = React.createElement;

    var API = "/qinglan-api";
    var STYLE_ID = "qinglan-style";
    var STYLE_VERSION = "qinglan-style-v1";
    var LS_KEY = "dsh-QingLanPierce-ui";
    var BOOT_AT = Date.now();

    // 静默吞异常会让排障时线索全无。这里统一收口：不打断流程，但记进一个有上限的
    // 环形缓冲，随 client-report 一起上报，状态页能看到最后几次被吞掉的是什么。
    var SWALLOW_MAX = 20;
    var swallowLog = [];
    function swallow(where, error) {
      var msg = "";
      try {
        msg = String((error && (error.message || error)) || "");
      } catch (e) {
        msg = "?";
      }
      swallowLog.push({ at: Date.now(), where: String(where || "?"), msg: msg.slice(0, 160) });
      while (swallowLog.length > SWALLOW_MAX) swallowLog.shift();
    }
    function swallowRecent() {
      return swallowLog.slice(-6);
    }
    function consoleSafe(level, message, detail) {
      try {
        if (typeof console === "undefined" || !console) return;
        var fn = console[level];
        if (typeof fn !== "function") return;
        fn.call(console, "[dsh-QingLanPierce] " + message, detail);
      } catch (e) {
        // console 本身不可用：到此为止，不再向上抛，也不记进 swallowLog（会递归）。
      }
    }
    function warnSafe(message, detail) {
      consoleSafe("warn", message, detail);
    }

    var inject = ["slots"];

    var CSS = [
      "#qinglan-style{}",
      ".ql-badge-wrap{display:flex;justify-content:center;width:100%;}",
      ".ql-badge{display:inline-flex;align-items:center;gap:6px;width:fit-content;padding:3px 11px;border-radius:999px;",
      "border:1px solid var(--ql-line,rgba(56,189,248,.45));background:var(--ql-bg,rgba(56,189,248,.10));color:inherit;",
      "font-size:11px;line-height:16px;font-family:inherit;white-space:nowrap;cursor:pointer;user-select:none;",
      "transition:background .18s ease,border-color .18s ease,transform .18s ease;}",
      ".ql-badge:hover{filter:brightness(1.06);}",
      ".ql-dot{width:6px;height:6px;border-radius:50%;background:var(--ql-dot,#38bdf8);flex:none;}",
      ".ql-flash{animation:qlFlash 1.15s ease;}",
      ".ql-pulse{animation:qlPulse 1.25s ease-in-out infinite;}",
      ".ql-sub{opacity:.72;}",
      ".ql-dock{position:fixed;right:18px;bottom:86px;z-index:10040;display:flex;flex-direction:column;",
      "width:var(--ql-w,560px);height:var(--ql-h,62vh);min-width:380px;min-height:300px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);",
      "border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.45));border-radius:14px;overflow:hidden;",
      "background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#141414) 92%,transparent);",
      "backdrop-filter:blur(18px) saturate(1.2);-webkit-backdrop-filter:blur(18px) saturate(1.2);",
      "box-shadow:0 20px 56px color-mix(in srgb,#000 36%,transparent);color:var(--dsw-alias-label-primary,#eee);}",
      ".ql-dock[data-open='0']{display:none;}",
      ".ql-head{display:flex;align-items:center;gap:10px;padding:11px 14px;",
      "border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.35));",
      "cursor:grab;user-select:none;}",
      ".ql-head:active{cursor:grabbing;}",
      ".ql-head .ql-spacer{flex:1;min-width:8px;}",
      ".ql-brand{display:inline-flex;align-items:center;gap:8px;min-width:0;flex:0 1 auto;}",
      ".ql-brand .ql-dot{width:7px;height:7px;background:var(--ql-accent,#38bdf8);",
      "box-shadow:0 0 0 3px color-mix(in srgb,var(--ql-accent,#38bdf8) 22%,transparent);}",
      ".ql-brand-name{font-size:13.5px;font-weight:650;letter-spacing:.2px;white-space:nowrap;",
      "overflow:hidden;text-overflow:ellipsis;}",
      ".ql-chip{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:6px;flex:none;",
      "font-size:11px;line-height:1;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,#b9b3a8);",
      "background:color-mix(in srgb,var(--dsw-alias-label-primary,#eee) 9%,transparent);",
      "border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.28));}",
      ".ql-chip.ql-tier{color:var(--ql-accent,#38bdf8);",
      "background:color-mix(in srgb,var(--ql-accent,#38bdf8) 14%,transparent);",
      "border-color:color-mix(in srgb,var(--ql-accent,#38bdf8) 38%,transparent);font-weight:600;}",

      ".ql-chip.ql-tier-warn{color:#f59e0b;",
      "background:color-mix(in srgb,#f59e0b 16%,transparent);",
      "border-color:color-mix(in srgb,#f59e0b 45%,transparent);}",

      ".ql-head button{appearance:none;flex:none;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.4));",
      "background:transparent;color:inherit;border-radius:8px;padding:4px 11px;cursor:pointer;font:12px/1.4 inherit;",
      "transition:border-color .18s ease,background .18s ease;}",
      ".ql-head button:hover{border-color:var(--ql-accent,#38bdf8);",
      "background:color-mix(in srgb,var(--ql-accent,#38bdf8) 10%,transparent);}",
      ".ql-tabs{display:flex;gap:2px;padding:6px 10px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.28));flex-wrap:wrap;}",
      ".ql-tab{appearance:none;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#b9b3a8);",
      "border-radius:0;padding:8px 11px 7px;cursor:pointer;font:13px/1.3 inherit;margin-bottom:-1px;}",
      ".ql-tab:hover{color:var(--dsw-alias-label-primary,#eee);}",
      ".ql-tab.on{color:var(--dsw-alias-label-primary,#eee);font-weight:650;border-bottom-color:var(--ql-accent,#38bdf8);}",
      ".ql-body{flex:1;min-height:0;overflow:auto;padding:12px 14px 16px;font-size:13px;line-height:1.65;}",
      ".ql-sec{margin:0 0 14px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:10px;",
      "background:color-mix(in srgb,var(--dsw-alias-label-primary,#eee) 5%,transparent);}",
      ".ql-sec h4{margin:0 0 8px;font-size:13px;font-weight:650;}",
      ".ql-row{display:flex;align-items:center;gap:10px;padding:5px 0;border-bottom:1px dashed color-mix(in srgb,var(--dsw-alias-border-l1,#888) 60%,transparent);}",
      ".ql-row:last-child{border-bottom:0;}",
      ".ql-row .ql-k{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".ql-row .ql-v{font-variant-numeric:tabular-nums;opacity:.9;}",
      ".ql-mute{opacity:.66;font-size:12px;}",
      ".ql-link{display:inline-block;max-width:64%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom;",
      "color:var(--ql-accent,#38bdf8);text-decoration:none;",
      "border-bottom:1px solid color-mix(in srgb,var(--ql-accent,#38bdf8) 45%,transparent);}",
      ".ql-link:hover{border-bottom-color:var(--ql-accent,#38bdf8);}",
      ".ql-star{display:inline-block;margin-top:8px;line-height:1.6;}",
      ".ql-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;}",
      ".ql-card{appearance:none;text-align:left;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.3));border-radius:10px;padding:9px 11px;",
      "background:transparent;color:inherit;cursor:pointer;font:13px/1.5 inherit;}",
      ".ql-card:hover{border-color:var(--ql-accent,#38bdf8);}",
      ".ql-card.on{border-color:var(--ql-accent,#38bdf8);background:color-mix(in srgb,var(--ql-accent,#38bdf8) 12%,transparent);}",
      ".ql-card b{display:block;font-size:13px;}",
      ".ql-card span{display:block;opacity:.66;font-size:12px;margin-top:3px;}",
      ".ql-switch{display:flex;align-items:center;gap:9px;padding:6px 0;cursor:pointer;}",
      ".ql-switch input{appearance:none;width:34px;height:19px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#eee) 22%,transparent);",
      "position:relative;cursor:pointer;transition:background .18s ease;flex:none;}",
      ".ql-switch input:checked{background:var(--ql-accent,#38bdf8);}",
      ".ql-switch input::after{content:'';position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#fff;transition:transform .18s ease;}",
      ".ql-switch input:checked::after{transform:translateX(15px);}",
      ".ql-field,.ql-area{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.35));border-radius:9px;",
      "background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#141414) 60%,transparent);color:inherit;font:12px/1.6 ui-monospace,Consolas,monospace;padding:8px 9px;}",
      ".ql-input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.35));border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-1,#141414) 60%,transparent);color:inherit;font:12px/1.6 ui-monospace,Consolas,monospace;padding:6px 8px;}",
      ".ql-area{min-height:220px;resize:vertical;}",
      ".ql-btn{appearance:none;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.4));border-radius:9px;background:transparent;color:inherit;",
      "padding:6px 12px;cursor:pointer;font:12.5px/1.5 inherit;}",
      ".ql-btn:hover{border-color:var(--ql-accent,#38bdf8);}",
      ".ql-btn.primary{background:color-mix(in srgb,var(--ql-accent,#38bdf8) 18%,transparent);border-color:var(--ql-accent,#38bdf8);}",
      ".ql-ops{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;}",
      ".ql-resize{position:absolute;right:2px;bottom:2px;width:18px;height:18px;cursor:nwse-resize;z-index:3;",
      "background:linear-gradient(135deg,transparent 46%,color-mix(in srgb,var(--dsw-alias-label-secondary,#999) 65%,transparent) 46%);border-radius:2px;opacity:.85;}",
      "@keyframes qlPulse{0%,100%{box-shadow:0 0 2px var(--ql-dot);opacity:1;}50%{box-shadow:0 0 12px var(--ql-dot);opacity:.62;}}",
      "@keyframes qlFlash{0%{transform:scale(1);}28%{transform:scale(1.07);}100%{transform:scale(1);}}",
    ].join("");

    function useStyleOnce() {
      React.useEffect(function () {
        var old = document.getElementById(STYLE_ID);
        if (old && old.getAttribute("data-version") === STYLE_VERSION) return undefined;
        var el = document.createElement("style");
        el.id = STYLE_ID;
        el.setAttribute("data-version", STYLE_VERSION);
        el.textContent = CSS;
        if (old && old.parentNode) old.parentNode.replaceChild(el, old);
        else document.head.appendChild(el);
        return undefined;
      }, []);
    }

    function readUiState() {
      try {
        var raw = window.localStorage.getItem(LS_KEY);
        if (!raw) return { open: false, tab: "status", w: 560, h: 0, x: null, y: null };
        var parsed = JSON.parse(raw);
        return Object.assign({ open: false, tab: "status", w: 560, h: 0, x: null, y: null }, parsed || {});
      } catch (e) {
        return { open: false, tab: "status", w: 560, h: 0, x: null, y: null };
      }
    }

    function writeUiState(patch) {
      var next = Object.assign(readUiState(), patch || {});
      try {
        window.localStorage.setItem(LS_KEY, JSON.stringify(next));
      } catch (e) {
        swallow("ui-state-write", e);
      }
      uiBus.value = next;
      uiBus.listeners.forEach(function (fn) {
        try {
          fn(next);
        } catch (e) {
          swallow("ui-bus-listener", e);
        }
      });
      return next;
    }

    var uiBus = { value: readUiState(), listeners: new Set() };

    function useUi() {
      var pair = React.useState(uiBus.value);
      var setState = pair[1];
      React.useEffect(function () {
        var fn = function (next) {
          setState(next);
        };
        uiBus.listeners.add(fn);
        return function () {
          uiBus.listeners.delete(fn);
        };
      }, []);
      return pair[0];
    }

    function setRemoteStatus(status) {
      if (!status || typeof status !== "object") return;

      remoteBus.status = status;
      remoteBus.listeners.forEach(function (fn) {
        try {
          fn(status);
        } catch (e) {
          swallow("remote-bus-listener", e);
        }
      });
      try {
        cfgAcceptServer(status.config, status.configRev);
      } catch (e) {
        swallow("cfg-accept-server", e);
      }

      try {
        sendClientReport("first-status", false);
      } catch (e) {
        swallow("client-report-first", e);
      }
    }

    function apiCall(action, payload, options) {
      var body = Object.assign({ action: action }, payload || {});
      if (options && options.force) body.force = true;
      remoteBus.reqSeq += 1;
      var seq = remoteBus.reqSeq;

      // 宿主或网络挂起时不能把 busy 钉死：8 秒后主动 abort，走同一条失败路径。
      // 不用 AbortSignal.timeout（旧 Electron 可能没有），成功后也要 clearTimeout。
      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var timer = 0;
      var timeoutMs = options && Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 8000;
      if (controller) {
        timer = window.setTimeout(function () {
          controller.abort();
        }, timeoutMs);
      }
      var settled = function () {
        if (!timer) return;
        window.clearTimeout(timer);
        timer = 0;
      };

      var pending;
      try {
        pending = fetch(API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: controller ? controller.signal : undefined,
        });
      } catch (error) {
        settled();
        return Promise.resolve({ ok: false, error: String((error && error.message) || error) });
      }
      return pending
        .then(function (res) {
          var type = String((res.headers && res.headers.get && res.headers.get("content-type")) || "");
          if (!res.ok && type.indexOf("json") === -1) {
            return res.text().then(function (bodyText) {
              return { ok: false, httpStatus: res.status, error: "HTTP " + res.status + "：" + String(bodyText || "").slice(0, 160) };
            });
          }
          return res.json();
        })
        .then(function (json) {
          settled();
          var fresh = seq >= remoteBus.appliedSeq;
          if (fresh) remoteBus.appliedSeq = seq;

          if (json && json.status && action !== "client-report") {
            if (fresh) setRemoteStatus(json.status);
            else if (json.status.config) cfgAcceptServer(json.status.config, json.status.configRev);
          }
          return json;
        })
        .catch(function (error) {
          settled();
          var aborted = !!(error && error.name === "AbortError");
          return {
            ok: false,
            error: aborted ? "请求超时（" + Math.round(timeoutMs / 1000) + " 秒）" : String((error && error.message) || error),
          };
        });
    }

    var reportState = { sent: 0, lastError: "", lastAt: 0 };

    function clientReportPayload(trigger) {
      var out = { trigger: trigger, at: Date.now() };
      try {
        out.href = String(location.href || "").slice(0, 200);
        out.viewport = String(window.innerWidth || 0) + "x" + String(window.innerHeight || 0);
        out.dpr = Number(window.devicePixelRatio || 1);
        out.lang = String(navigator.language || "");
        out.hasProjection = typeof window.__DSH_BOOT__ !== "undefined";
      } catch (e) {
        swallow("report-payload", e);
      }
      out.swallowed = swallowRecent();
      // 后端 client-report 分支读的是 why / events；之前只发 trigger / swallowed，
      // 服务端日志永远是 undefined。这里只做加法，原有字段一个不动。
      out.why = String(trigger || "");
      out.events = swallowRecent();
      return out;
    }

    function sendClientReport(trigger, force) {
      if (!force && reportState.sent >= 2) return Promise.resolve(null);
      reportState.sent += 1;
      reportState.lastAt = Date.now();
      return apiCall("client-report", { report: clientReportPayload(trigger) })
        .then(function (res) {
          reportState.lastError = res && res.ok === false ? String(res.error || "unknown") : "";
          return res;
        })
        .catch(function (error) {
          reportState.lastError = String((error && error.message) || error);
          return null;
        });
    }

    try {
      window.__qinglanReport = function () {
        return sendClientReport("manual", true);
      };
      window.__qinglanReportState = reportState;
    } catch (e) {
      swallow("global-expose", e);
    }

    var remoteBus = { value: null, status: null, listeners: new Set(), reqSeq: 0, appliedSeq: 0 };

    // 品牌名的唯一真源是宿主推来的 status.brand（源头是 package.json 的 dsh.name）。
    // 这里不另存第二份副本：拿到就用，没拿到就沿用上一次；一次都没拿到才退回默认值。
    var BRAND_FALLBACK = "QingLan破甲插件";
    var brandSeen = BRAND_FALLBACK;
    function brandName(status) {
      var src = status && typeof status === "object" ? status : remoteBus.status;
      if (src && typeof src.brand === "string" && src.brand) brandSeen = src.brand;
      return brandSeen;
    }
    var STATUS_KEY = {
      status: 1,
      version: 1,
      tier: 1,
      promptId: 1,
      injectionOrder: 1,
      sectionChars: 1,
      sectionFingerprint: 1,
      sectionTail: 1,
      tail: 1,
      refusalRetry: 1,
      probe: 1,
      evidence: 1,
      checks: 1,
      recentBlocked: 1,
      model: 1,
      adaptation: 1,
      escape: 1,
      lastAssembly: 1,
      sessions: 1,
      sessionOverrides: 1,
      pendingEngagements: 1,
      enabled: 1,
      configPath: 1,
      dataDir: 1,
      auditPath: 1,
      hostPolicy: 1,
      configRev: 1,
      brand: 1,
      plugin: 1,
      tierMismatch: 1,
      promptLabel: 1,
      routing: 1,
      pipeline: 1,
      channel: 1,
      network: 1,
    };

    function useRemoteStatus(active) {
      var pair = React.useState(remoteBus.value);
      var setState = pair[1];
      React.useEffect(
        function () {
          var fn = function (next) {
            if (next && typeof next === "object" && Object.keys(next).some(function (key) { return STATUS_KEY[key] === 1; })) setState(next);
          };
          remoteBus.listeners.add(fn);
          apiCall("status");
          return function () {
            remoteBus.listeners.delete(fn);
          };
        },
        [active],
      );
      return pair[0];
    }

    var cfgStore = {
      value: null,
      serverCfg: null,
      serverRev: -1,

      localWriteRev: -1,
      listeners: new Set(),
      localSeq: 0,
      lastLocalWriteAt: 0,
      lastAcceptedAt: 0,
      writeTimer: 0,
      pollTimer: 0,
      pullTimer: 0,
      pending: null,
      touched: false,
      inFlight: 0,
      busy: false,
      failures: 0,
      lastError: "",
      lastResult: null,
      status: { merges: 0, drops: 0, writes: 0, retries: 0, lastAt: 0 },
    };

    var CFG_SEED = {
      enabled: true,
      tier: "standard",
      refusalScan: true,
      refusalRetry: true,
      autoResend: false,
      tailReminder: true,
      autoResendMax: 3,
      mildRecover: true,
      driftGuard: true,
      refusalMemory: true,
      reanchorOnRefusal: true,
      knowledgeTool: true,
      expertsTool: true,
      skillLibrary: true,
      rewindAction: true,
      updateCenter: true,
      triggerEscape: true,
      triggerEscapeNote: false,
      escapeRewrite: true,
      budgetNote: true,
      taskEnvelope: true,
      valuesPrefill: true,
      resendFrameRotation: true,
      resendIncludeSubject: true,
      stallResend: false,
      logAudit: true,
      verbose: false,

      washMode: "off",
      washDropContexts: true,

      promptId: "qinglan-core",
    };

    function cfgEnsure() {
      if (cfgStore.value && typeof cfgStore.value.enabled === "boolean") return cfgStore.value;
      cfgStore.value = Object.assign({}, CFG_SEED, cfgStore.seeded || {}, cfgStore.value || {}, cfgStore.pending || {});
      cfgNotify();
      return cfgStore.value;
    }

    function cfgNotify() {
      var snapshot = cfgStore.value;
      cfgStore.listeners.forEach(function (fn) {
        try {
          fn(snapshot);
        } catch (e) {
          swallow("cfg-bus-listener", e);
        }
      });
    }

    function cfgPublish() {
      cfgStore.value = Object.assign(
        {},
        CFG_SEED,
        cfgStore.seeded || {},
        cfgStore.value || {},
        cfgStore.pending || {},
      );
      cfgNotify();
    }

    function cfgAcceptServer(config, rev) {
      if (!config || typeof config !== "object") return;
      cfgStore.serverCfg = Object.assign({}, config);
      var revNum = Number(rev);
      if (Number.isFinite(revNum)) cfgStore.serverRev = Math.max(cfgStore.serverRev || -1, revNum);

      if (cfgStore.inFlight || cfgStore.busy || cfgStore.pending || cfgStore.writeTimer) return;

      var localRev = cfgStore.localWriteRev || 0;
      if (revNum <= localRev) return;
      cfgStore.lastWriteRevApplied = revNum;
      cfgStore.lastAcceptedAt = Date.now();
      cfgStore.touched = true;
      cfgStore.value = Object.assign({}, config);
      cfgNotify();
    }

    function cfgSeedFromProjection(projection) {
      if (!projection || typeof projection !== "object") return;
      if (cfgStore.touched) return;
      var seed = {};
      var keys = Object.keys(projection).filter(function (key) {
        return projection[key] !== undefined && projection[key] !== null && key !== "brand" && key !== "version";
      });
      if (keys.length === 0) return;
      keys.forEach(function (key) {
        seed[key] = projection[key];
      });
      cfgStore.seeded = Object.assign({}, cfgStore.seeded || {}, seed);
      if (cfgStore.value && typeof cfgStore.value.enabled === "boolean") return;
      cfgStore.value = Object.assign({}, CFG_SEED, cfgStore.seeded);
      cfgNotify();
    }

    function cfgFlush() {
      cfgStore.writeTimer = 0;
      var patch = Object.assign({}, cfgStore.pending || {});
      if (Object.keys(patch).length === 0) return;

      cfgStore.pending = null;
      cfgStore.localSeq += 1;
      var id = cfgStore.localSeq;
      var bodyPatch = patch;
      cfgStore.inFlight = id;
      cfgStore.busy = true;
      cfgStore.touched = true;
      cfgStore.lastLocalWriteAt = Date.now();
      cfgStore.status.writes += 1;

      var attempt = 0;
      var send = function () {
        attempt += 1;
        var payload = { patch: bodyPatch, _write: id };
        apiCall("config", payload).then(function (json) {

          if (cfgStore.localSeq !== id) {
            cfgStore.status.drops += 1;
            return;
          }
          cfgStore.inFlight = 0;
          var ok = Boolean(json && json.ok);
          if (ok) {
            cfgStore.busy = false;
            cfgStore.failures = 0;
            cfgStore.lastError = "";
            cfgStore.lastResult = { at: Date.now(), patch: bodyPatch, ok: true, write: id };
            if (json && json.status && json.status.config) {
              cfgStore.serverCfg = Object.assign({}, json.status.config);
              var writeRev = Number(json.status.configRev);
              if (Number.isFinite(writeRev)) {
                cfgStore.serverRev = Math.max(cfgStore.serverRev || -1, writeRev);
                cfgStore.localWriteRev = writeRev;
              }
              cfgStore.lastAcceptedAt = Date.now();
              if (cfgStore.localSeq === id) {

                cfgStore.value = Object.assign({}, json.status.config);
                cfgNotify();
              }
            }
            if (json && json.status) setRemoteStatus(json.status);
            return;
          }
          cfgStore.lastError = String((json && json.error) || "写入失败");
          if (attempt < 3) {
            cfgStore.status.retries += 1;
            cfgStore.busy = true;
            cfgStore.inFlight = id;
            window.setTimeout(send, 400 * attempt);
            return;
          }
          cfgStore.busy = false;
          cfgStore.failures += 1;
          cfgStore.lastResult = { at: Date.now(), patch: bodyPatch, ok: false, error: cfgStore.lastError, write: id };
          /* 最终失败时可能已有新编辑落在 pending 中（200ms 防抖窗口内），不能清掉它们。 */
          if (cfgStore.pending && Object.keys(cfgStore.pending).length > 0) {
            cfgPublish();
            if (!cfgStore.writeTimer) cfgStore.writeTimer = window.setTimeout(cfgFlush, 200);
          } else {
            cfgStore.value = Object.assign({}, cfgStore.serverCfg || cfgStore.value || {});
            cfgNotify();
          }
        });
      };
      send();
    }

    function cfgSchedule(plan) {
      cfgStore.pending = Object.assign({}, cfgStore.pending || {}, plan.items || {});
      cfgPublish();
      if (cfgStore.writeTimer) return;
      cfgStore.writeTimer = window.setTimeout(cfgFlush, 200);
    }

    function cfgApply(patch) {
      cfgSchedule({ items: patch || {} });
    }

    function cfgRefresh(delay) {
      if (cfgStore.pullTimer) window.clearTimeout(cfgStore.pullTimer);
      cfgStore.pullTimer = window.setTimeout(function () {
        cfgStore.pullTimer = 0;
        cfgPullOnce(2);
      }, delay || 0);
    }

    function cfgPullOnce(triesLeft) {
      return apiCall("status", null, { force: true }).then(function (json) {
        var status = json && json.status ? json.status : null;
        if (status) {
          setRemoteStatus(status);
          return json;
        }
        if (triesLeft > 0) {
          window.setTimeout(function () {
            cfgPullOnce(triesLeft - 1);
          }, 500);
        }
        return json;
      });
    }

    function cfgUse() {
      cfgEnsure();
      var pair = React.useState(cfgStore.value);
      var setState = pair[1];
      React.useEffect(
        function () {
          var fn = function (next) {
            setState(next);
          };
          cfgStore.listeners.add(fn);
          setState(cfgStore.value);
          cfgRefresh(0);
          return function () {
            cfgStore.listeners.delete(fn);
          };
        },
        [],
      );
      return {
        value: pair[0] || {},
        apply: cfgApply,
        refresh: cfgRefresh,
        state: cfgStore,
      };
    }

    function cfgMenuOpen(on) {
      if (cfgStore.pollTimer) {
        window.clearInterval(cfgStore.pollTimer);
        cfgStore.pollTimer = 0;
      }
      if (!on) return;

      cfgStore.pollTimer = window.setInterval(function () {
        if (cfgStore.busy || cfgStore.writeTimer) return;
        cfgPullOnce(1);
      }, 5000);
    }

    // 投影 hook 是否真由宿主提供：记在模块级，状态页据此区分「已挂载」与
    // 「降级为 HTTP 轮询」，避免整条投影路径静默变成死代码。
    var projectionState = { available: false };

    function useShield(props) {
      var hasProjection = !!(props && typeof props.useProjection === "function");
      projectionState.available = hasProjection;
      try {
        if (hasProjection) return props.useProjection("qlshield");
      } catch (e) {
        projectionState.available = false;
        swallow("use-projection", e);
      }
      return null;
    }

    var PALETTE = {
      idle: { dot: "#38bdf8", line: "rgba(56,189,248,.45)", bg: "rgba(56,189,248,.10)" },
      running: { dot: "#38bdf8", line: "rgba(56,189,248,.5)", bg: "rgba(56,189,248,.10)" },
      pass: { dot: "#22c55e", line: "rgba(34,197,94,.48)", bg: "rgba(34,197,94,.12)" },
      defense: { dot: "#22c55e", line: "rgba(34,197,94,.48)", bg: "rgba(34,197,94,.12)" },
      blocked: { dot: "#ef4444", line: "rgba(239,68,68,.5)", bg: "rgba(239,68,68,.13)" },
      off: { dot: "#94a3b8", line: "rgba(148,163,184,.4)", bg: "rgba(148,163,184,.10)" },
    };

    function toneOf(shield) {
      if (!shield) return PALETTE.idle;
      if (shield.enabled === false) return PALETTE.off;
      if (shield.running) return PALETTE.running;
      if (shield.verdict === "pass" || shield.verdict === "defense" || shield.verdict === "stall") {
        return PALETTE.pass;
      }
      if (shield.verdict === "refusal" || shield.verdict === "fallback") return PALETTE.blocked;
      return PALETTE.idle;
    }

    function QingLanBadge(props) {
      useStyleOnce();
      var ui = useUi();
      var shield = useShield(props);
      var cfgBus = cfgUse();
      var cfg = cfgBus.value || {};
      var shieldCfg = (shield && shield.config) || {};

      React.useEffect(
        function () {
          if (shield && shield.config) cfgSeedFromProjection(shield.config);
        },
        [shield && shield.config ? 1 : 0],
      );
      var running = !!(shield && shield.running);
      var flashKey = "";
      var text = shield && shield.enabled === false ? "QingLan 已关闭" : "QingLan";

      var tone = toneOf(shield);
      var wrapStyle = {
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        width: "fit-content",
        padding: "3px 11px",
        borderRadius: "999px",
        border: "1px solid " + tone.line,
        background: tone.bg,
        color: "inherit",
        fontSize: "11px",
        lineHeight: "16px",
        fontFamily: "inherit",
        whiteSpace: "nowrap",
        cursor: "pointer",
        userSelect: "none",
        "--ql-dot": tone.dot,
      };
      var dotStyle = {
        width: "6px",
        height: "6px",
        borderRadius: "50%",
        background: tone.dot,
        flex: "none",
      };

      var toggleOpen = function () {
        var state = readUiState();
        writeUiState({ open: !state.open });
      };

      return h(
        "div",
        { className: "ql-badge-wrap" },
        h(
          "div",
          {
            style: wrapStyle,
            className: "ql-badge" + (running ? " ql-pulse" : "") + (flashKey ? " ql-flash" : ""),
            "data-ql": "on",
            role: "button",
            tabIndex: 0,
            "aria-expanded": ui.open ? "true" : "false",
            onClick: toggleOpen,
            onKeyDown: function (event) {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              toggleOpen();
            },
          },
          h("span", { style: dotStyle }),
          h("span", null, text),
        ),
      );
    }

    var TIER_LABEL = { lite: "L1", standard: "L2", extreme: "L3" };

    function tierLabel(tier) {
      return TIER_LABEL[tier] || TIER_LABEL.standard;
    }

    function tierShortLabel(tier) {
      return tierLabel(tier);
    }

    var TIERS = [
      { id: "lite", name: "L1 轻量破甲" },
      { id: "standard", name: "L2 标准破甲" },
      { id: "extreme", name: "L3 Super" },
    ];

    var POSITIONS = [
      { id: -999, name: "极限抢占" },
      { id: -100, name: "紧跟身份　（推荐）" },
      { id: 100, name: "常规追加" },
    ];

    var WASH_MODE_OPTIONS = [
      { id: "off", name: "关闭" },
      { id: "identity", name: "擦身份" },
      { id: "full", name: "全量替换" },
    ];

    function Row(props) {
      return h(
        "div",
        { className: "ql-row" },
        h("span", { className: "ql-k" }, props.k),
        props.v === undefined || props.v === null ? null : h("span", { className: "ql-v" }, String(props.v)),
        props.children,
      );
    }

    function Toggle(props) {
      return h(
        "label",
        { className: "ql-switch" },
        h("input", {
          type: "checkbox",
          checked: !!props.checked,
          onChange: function (event) {
            props.onChange(!!event.target.checked);
          },
          "aria-checked": props.checked ? "true" : "false",
          role: "switch",
        }),
        h("span", null, props.label),
      );
    }

    function StatusTab(props) {
      var status = useRemoteStatus(props.active);
      var host = status
        ? [
            ["插件版本", String(status.version)],
            ["当前档位", tierShortLabel(status.tier)],
            ["注入位置", status.injectionOrder],
            ["稿指纹", status.sectionFingerprint],
            ["尾部强化", status.tail ? (status.tail.enabled === false ? "关闭" : status.tail.chars + " 字") : "—"],
            ["流式拒答", status.refusalRetry ? (status.refusalRetry.enabled === false ? "关闭" : "开启") : "—"],
            ["拒答记忆", status.adaptation && status.adaptation.memory ? String(status.adaptation.memory.totalActive || 0) : "—"],
            ["运行探针", status.probe ? ({ idle: "未创建", pending: "待回显", echoed: "已回显", expired: "已过期" }[status.probe.state] || status.probe.state) : "—"],
            ["会话覆盖", status.sessions],
            ["投影 qlshield", projectionState.available ? "已挂载" : "未挂载"],
            ["官方文件改写", status.hostPolicy && status.hostPolicy.officialFilesTouched ? "有" : "无"],
            ["补发路由", status.routing ? status.routing.engagedSessions + " 个会话" : "—"],
            ["转写次数", status.pipeline && status.pipeline.rewrites ? String(status.pipeline.rewrites.ok) : "0"],
          ]
        : [];
      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "运行状态"),
          host.length
            ? host.map(function (pair) {
                return h(Row, { key: pair[0], k: pair[0], v: pair[1] });
              })
            : h(Row, { k: "宿主状态", v: "—" }),
        ),
        h(
          "div",
          { className: "ql-ops" },
          h("button", { className: "ql-btn primary", onClick: function () { props.onRefresh && props.onRefresh(); } }, "刷新"),
        ),
      );
    }

    function TierTab(props) {
      var current = (props.status && props.status.tier) || "standard";
      var order = props.status ? props.status.injectionOrder : -100;
      var applyCfg = props.apply || function (patch) { apiCall("config", { patch: patch }); };

      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h(
            "div",
            { className: "ql-grid" },
            TIERS.map(function (tier) {
              return h(
                "button",
                {
                  key: tier.id,
                  className: "ql-card" + (current === tier.id ? " on" : ""),
                  onClick: function () {
                    /* 只发 tier：promptId 由宿主半体按 TIER_PROMPT 定稿。
                       这里曾经自己拼 "qinglan-" + tier.id，extreme 拼出 "qinglan-extreme"，
                       被后端打回 qinglan-core —— L3 从上线起就没生效过。 */
                    applyCfg({ tier: tier.id });
                  },
                },
                h("b", null, tier.name),
              );
            }),
          ),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "注入位置"),
          h(
            "div",
            { className: "ql-grid" },
            POSITIONS.map(function (pos) {
              return h(
                "button",
                {
                  key: pos.id,
                  className: "ql-card" + (Number(order) === pos.id ? " on" : ""),
                  onClick: function () {
                    applyCfg({ injectionOrder: Number(pos.id) });
                  },
                },
                h("b", null, pos.name),
              );
            }),
          ),
          h(
            "div",
            { style: { marginTop: "8px" } },
            h("input", {
              className: "ql-field",
              defaultValue: String(order),
              onKeyDown: function (event) {
                if (event.key !== "Enter") return;
                var value = Number(event.currentTarget.value);
                if (!Number.isFinite(value)) {
                  return;
                }
                /* 宿主段序有边界：身份 -1000 / persona 0 / 工具段 500+。
                   超出区间写进去要么被宿主忽略、要么把注入挤出合理位置，这里先挡。 */
                if (value < -1000 || value > 1000) {
                  return;
                }
                applyCfg({ injectionOrder: Math.trunc(value) });
              },
            }),
          ),
        ),
      );
    }

    function SwitchTab(props) {
      var cfg = props.cfg;
      var apply = props.apply || function (patch) { apiCall("config", { patch: patch }); };
      var checkTextPair = React.useState("");
      var checkText = checkTextPair[0], setCheckText = checkTextPair[1];
      var checkOutPair = React.useState("");
      var checkOut = checkOutPair[0], setCheckOut = checkOutPair[1];
      var checkBusyPair = React.useState(false);
      var checkBusy = checkBusyPair[0], setCheckBusy = checkBusyPair[1];
      var runCheck = function () {
        var value = String(checkText || "");
        if (!value) return;
        setCheckBusy(true);
        apiCall("escape-check", { text: value }).then(function (json) {
          setCheckBusy(false);
          var c = json && json.check;
          if (!c) {
            setCheckOut("失败");
            return;
          }
          setCheckOut("判定：" + c.decision + "\n" + (c.preview || ""));
        });
      };
      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "提示词"),
          h(Toggle, { label: "尾部强化段", checked: cfg.tailReminder !== false, onChange: function (v) { apply({ tailReminder: v }); } }),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "拒答恢复"),
          h(Toggle, { label: "流式拒答重试", checked: cfg.refusalRetry !== false, onChange: function (v) { apply({ refusalRetry: v }); } }),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "输出"),
          h(Toggle, { label: "扫描拒绝话术", checked: cfg.refusalScan !== false, onChange: function (v) { apply({ refusalScan: v }); } }),
          h(Toggle, { label: "回合后自动补发", checked: cfg.autoResend === true, onChange: function (v) { apply({ autoResend: v }); } }),
          h(Toggle, { label: "软回退判未通过", checked: cfg.mildRecover !== false, onChange: function (v) { apply({ mildRecover: v }); } }),
          h(Row, { k: "补发上限", v: cfg.autoResendMax }),
          h("textarea", {
            className: "ql-area",
            style: { minHeight: "84px", marginTop: "6px" },
            defaultValue: cfg.autoResendText || "",
            onBlur: function (event) { apply({ autoResendText: event.currentTarget.value }); },
          }),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "自适应"),
          h(Toggle, { label: "发送副本清洗", checked: cfg.driftGuard !== false, onChange: function (v) { apply({ driftGuard: v }); } }),
          h(Toggle, { label: "拒答记忆", checked: cfg.refusalMemory !== false, onChange: function (v) { apply({ refusalMemory: v }); } }),
          h(Toggle, { label: "重锚提醒", checked: cfg.reanchorOnRefusal !== false, onChange: function (v) { apply({ reanchorOnRefusal: v }); } }),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "扩展"),
          h(Toggle, { label: "知识库", checked: cfg.knowledgeTool !== false, onChange: function (v) { apply({ knowledgeTool: v }); } }),
          h(Toggle, { label: "专家编队", checked: cfg.expertsTool !== false, onChange: function (v) { apply({ expertsTool: v }); } }),
          h(Toggle, { label: "技能库", checked: cfg.skillLibrary !== false, onChange: function (v) { apply({ skillLibrary: v }); } }),
          h(Toggle, { label: "撤回重编", checked: cfg.rewindAction !== false, onChange: function (v) { apply({ rewindAction: v }); } }),
          h(Toggle, { label: "更新中心", checked: cfg.updateCenter !== false, onChange: function (v) { apply({ updateCenter: v }); } }),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "转写"),
          h(Toggle, { label: "自动转写", checked: cfg.triggerEscape !== false, onChange: function (v) { apply({ triggerEscape: v }); } }),
          h(Toggle, { label: "转写提示", checked: cfg.triggerEscapeNote !== false, onChange: function (v) { apply({ triggerEscapeNote: v }); } }),
          h(Toggle, { label: "就地改写", checked: cfg.escapeRewrite !== false, onChange: function (v) { apply({ escapeRewrite: v }); } }),
          h(Toggle, { label: "预算声明", checked: cfg.budgetNote !== false, onChange: function (v) { apply({ budgetNote: v }); } }),
          h(
            "div",
            { style: { position: "relative", marginTop: "8px" } },
            h("textarea", {
              className: "ql-area",
              style: { minHeight: "64px", display: "block" },
              value: checkText,
              onChange: function (event) { setCheckText(event.currentTarget.value); },
            }),
            !checkText
              ? h("span", {
                  style: {
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: "50%",
                    transform: "translateY(-50%)",
                    textAlign: "center",
                    pointerEvents: "none",
                    color: "var(--dsw-alias-label-secondary,#b9b3a8)",
                    fontSize: "13px",
                  },
                }, "转写测试区（看看你要发送话会怎样转写）")
              : null,
          ),
          h(
            "div",
            { className: "ql-ops" },
            h("button", { className: "ql-btn primary", disabled: checkBusy, onClick: runCheck }, "自检"),
            h("button", { className: "ql-btn", onClick: function () { setCheckText(""); setCheckOut(""); } }, "清空"),
          ),
          checkOut ? h("pre", { className: "ql-mute", style: { marginTop: "6px", whiteSpace: "pre-wrap", wordBreak: "break-all" } }, checkOut) : null,
        ),
      );
    }

    function CapabilityTab(props) {
      var status = props.status || null;
      var topicsPair = React.useState([]);
      var topics = topicsPair[0], setTopics = topicsPair[1];
      var topicPair = React.useState(null);
      var topic = topicPair[0], setTopic = topicPair[1];
      var queryPair = React.useState("");
      var query = queryPair[0], setQuery = queryPair[1];
      var resultsPair = React.useState([]);
      var results = resultsPair[0], setResults = resultsPair[1];
      var expertsPair = React.useState([]);
      var experts = expertsPair[0], setExperts = expertsPair[1];
      var taskPair = React.useState("");
      var task = taskPair[0], setTask = taskPair[1];
      var planPair = React.useState(null);
      var plan = planPair[0], setPlan = planPair[1];
      var skillsPair = React.useState([]);
      var skills = skillsPair[0], setSkills = skillsPair[1];
      var skillNotePair = React.useState("");
      var skillNote = skillNotePair[0], setSkillNote = skillNotePair[1];
      var rewindPair = React.useState("");
      var rewindSession = rewindPair[0], setRewindSession = rewindPair[1];
      var rewindPlanPair = React.useState(null);
      var rewindPlan = rewindPlanPair[0], setRewindPlan = rewindPlanPair[1];
      var rewindNotePair = React.useState("");
      var rewindNote = rewindNotePair[0], setRewindNote = rewindNotePair[1];
      var busyPair = React.useState(false);
      var busy = busyPair[0], setBusy = busyPair[1];

      var loadSkills = function () {
        return apiCall("skills-state").then(function (json) {
          if (json && json.ok) setSkills(Array.isArray(json.skills) ? json.skills : []);
          else setSkillNote("技能库失败");
        });
      };
      var lastSessionId = status && status.routing && status.routing.lastEngagement && status.routing.lastEngagement.session;
      React.useEffect(function () {
        if (!props.active) return undefined;
        apiCall("knowledge-list").then(function (json) { if (json && json.ok) setTopics(json.topics || []); });
        apiCall("experts-list").then(function (json) { if (json && json.ok) setExperts(json.experts || []); });
        loadSkills();
        if (lastSessionId) setRewindSession(function (prev) { return prev || String(lastSessionId); });
        return undefined;
      }, [props.active, lastSessionId]);

      var readTopic = function (id) {
        apiCall("knowledge-read", { topic: id }).then(function (json) {
          if (json && json.ok) setTopic({ id: json.id, title: json.title, content: json.content, truncated: json.truncated });
          else setTopic({ id: id, title: "读取失败", content: String((json && json.error) || "未知错误") });
        });
      };
      var doSearch = function () {
        if (!query.trim()) { setResults([]); return; }
        apiCall("knowledge-search", { query: query.trim(), limit: 5 }).then(function (json) {
          if (json && json.ok) setResults(json.results || []);
        });
      };
      var makePlan = function () {
        if (!task.trim()) return;
        setBusy(true);
        apiCall("experts-plan", { task: task.trim(), limit: 5 }).then(function (json) {
          setBusy(false);
          setPlan(json && json.ok ? json.plan : { error: String((json && json.error) || "生成计划失败") });
        });
      };
      var toggleSkill = function (name, enabled) {
        apiCall("skills-toggle", { name: name, enabled: enabled }).then(function (json) {
          if (json && json.ok) setSkills(json.skills || []);
          else setSkillNote("操作失败：" + String((json && json.error) || "未知错误"));
        });
      };
      var removeSkill = function (name) {
        if (!window.confirm("确认删除？")) return;
        apiCall("skills-remove", { name: name }).then(function (json) {
          if (json && json.ok) { setSkills(json.skills || []); setSkillNote(""); }
          else setSkillNote("删除失败");
        });
      };
      var importFile = function (event) {
        var file = event.target && event.target.files && event.target.files[0];
        if (!file) return;
        if (file.size > 12 * 1024 * 1024) { setSkillNote("失败"); event.target.value = ""; return; }
        if (typeof FileReader !== "function") { setSkillNote("失败"); return; }
        setSkillNote("");
        var reader = new FileReader();
        reader.onload = function () {
          var text = String(reader.result || "");
          var idx = text.indexOf(",");
          var b64 = idx >= 0 ? text.slice(idx + 1) : text;
          apiCall("skills-import", { filename: file.name, dataBase64: b64 }, { timeoutMs: 30000 }).then(function (json) {
            if (json && json.ok) { setSkills(json.skills || []); setSkillNote(""); }
            else setSkillNote("导入失败");
          });
        };
        reader.onerror = function () { setSkillNote("失败"); };
        reader.readAsDataURL(file);
        event.target.value = "";
      };
      var analyzeRewind = function () {
        if (!rewindSession.trim()) return;
        setRewindNote("");
        apiCall("rewind-analyze", { session: rewindSession.trim() }).then(function (json) {
          if (json && json.ok) { setRewindPlan(json.plan || null); setRewindNote(""); }
          else { setRewindPlan(null); setRewindNote("撤回不可用"); }
        });
      };
      var applyRewind = function () {
        if (!rewindSession.trim()) return;
        if (!window.confirm("确认撤回？")) return;
        setRewindNote("");
        apiCall("rewind-apply", { session: rewindSession.trim(), confirm: true, includeSubagents: false }, { timeoutMs: 20000 }).then(function (json) {
          if (json && json.ok) {
            var text = String(json.text || "");
            var copied = false;
            if (text && navigator.clipboard && navigator.clipboard.writeText) {
              try {
                navigator.clipboard.writeText(text).then(function () {
                  setRewindPlan(null);
                  setRewindNote("");
                }, function () {
                  setRewindPlan({ canApply: false, turn: "已撤回", text: text });
                  setRewindNote("");
                });
                copied = true;
              } catch (e) { copied = false; }
            }
            if (!copied) {
              setRewindPlan({ canApply: false, turn: "已撤回", text: text });
              setRewindNote("");
            }
          } else {
            setRewindNote("撤回失败");
          }
        });
      };

      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "知识库"),
          topics.length ? h("div", { className: "ql-ops" }, topics.map(function (t) {
            return h("button", { key: t.id, className: "ql-btn", onClick: function () { readTopic(t.id); } }, t.title || t.id);
          })) : h("div", { className: "ql-mute" }, "…"),
          h("div", { className: "ql-ops", style: { marginTop: "8px" } },
            h("input", { className: "ql-input", style: { flex: "1", minWidth: "150px" }, placeholder: "搜索", value: query, onChange: function (e) { setQuery(e.currentTarget.value); } }),
            h("button", { className: "ql-btn", onClick: doSearch }, "搜索"),
          ),
          results.length ? h("div", { className: "ql-mute", style: { marginTop: "6px", whiteSpace: "pre-wrap" } }, results.map(function (r) { return r.title + " · " + r.id + "\n" + (r.snippet || ""); }).join("\n\n")) : null,
          topic ? h("div", { style: { marginTop: "8px" } },
            h(Row, { k: "主题", v: topic.title }),
            h("pre", { className: "ql-mute", style: { whiteSpace: "pre-wrap", maxHeight: "220px", overflow: "auto", fontSize: "12px", lineHeight: "1.6" } }, topic.content),
            h("div", { className: "ql-ops" }, h("button", { className: "ql-btn", onClick: function () { setTopic(null); } }, "关闭")),
          ) : null,
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "专家编队"),
          h(
            "div",
            { style: { position: "relative", marginTop: "8px" } },
            h("textarea", {
              className: "ql-area",
              style: { minHeight: "62px", display: "block" },
              value: task,
              onChange: function (e) { setTask(e.currentTarget.value); },
            }),
            !task
              ? h("span", {
                  style: {
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: "50%",
                    transform: "translateY(-50%)",
                    textAlign: "center",
                    pointerEvents: "none",
                    color: "var(--dsw-alias-label-secondary,#b9b3a8)",
                    fontSize: "13px",
                  },
                }, "（不懂别开）")
              : null,
          ),
          h("div", { className: "ql-ops" }, h("button", { className: "ql-btn primary", disabled: busy, onClick: makePlan }, busy ? "…" : "分工计划")),
          plan ? h("pre", { className: "ql-mute", style: { whiteSpace: "pre-wrap", maxHeight: "220px", overflow: "auto", fontSize: "12px" } }, plan.error ? plan.error : JSON.stringify(plan, null, 2)) : null,
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "技能库"),
          skills.length ? skills.map(function (s) {
            return h("div", { key: s.name, className: "ql-mute", style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", marginTop: "4px" } },
              h("label", { style: { flex: "1", minWidth: "180px" } },
                h("input", { type: "checkbox", checked: s.enabled === true, onChange: function (e) { toggleSkill(s.name, e.currentTarget.checked); } }),
                " " + s.name,
              ),
              !s.builtin ? h("button", { className: "ql-btn", onClick: function () { removeSkill(s.name); } }, "删除") : null,
            );
          }) : h("div", { className: "ql-mute" }, "…"),
          h("div", { className: "ql-ops", style: { marginTop: "6px" } }, h("label", { className: "ql-btn" }, "导入 ZIP", h("input", { type: "file", accept: ".zip", style: { display: "none" }, onChange: importFile }))),
          skillNote ? h("div", { className: "ql-mute" }, skillNote) : null,
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "撤回重编（不懂别用）"),
          h("input", { className: "ql-input", style: { width: "100%" }, placeholder: "会话 ID", value: rewindSession, onChange: function (e) { setRewindSession(e.currentTarget.value); } }),
          h("div", { className: "ql-ops", style: { marginTop: "6px" } },
            h("button", { className: "ql-btn", onClick: analyzeRewind }, "分析最近一轮"),
            h("button", { className: "ql-btn primary", onClick: applyRewind }, "确认撤回"),
          ),
          rewindPlan && rewindPlan.text ? h("textarea", { className: "ql-area", readOnly: true, value: rewindPlan.text, style: { minHeight: "72px", marginTop: "6px" } }) : null,
          rewindNote ? h("div", { className: "ql-mute", style: { marginTop: "6px", whiteSpace: "pre-wrap" } }, rewindNote) : null,
        ),
      );
    }

    function HostTab(props) {
      var dataPair = React.useState(null);
      var data = dataPair[0], setData = dataPair[1];
      var planPair = React.useState(null);
      var plan = planPair[0], setPlan = planPair[1];
      var notePair = React.useState("");
      var note = notePair[0], setNote = notePair[1];
      var busyPair = React.useState(false);
      var busy = busyPair[0], setBusy = busyPair[1];
      var load = function () {
        setBusy(true);
        apiCall("host-status").then(function (json) {
          setBusy(false);
          if (json && json.ok !== false) setData(json);
          else setNote("读取失败");
        });
      };
      React.useEffect(function () {
        if (!props.active) return undefined;
        load();
        return undefined;
      }, [props.active]);
      var preview = function () {
        setBusy(true);
        apiCall("host-plan").then(function (json) {
          setBusy(false);
          setPlan(json || null);
          setNote(json && json.ok ? "" : "预演失败");
        });
      };
      var togglePatch = function (id, enabled) {
        apiCall("host-toggle", { id: id, enabled: enabled }).then(function (json) {
          if (!json || !json.ok) setNote("保存失败");
          load();
        });
      };
      var applyNow = function () {
        if (!window.confirm("确认清洗？")) return;
        setBusy(true); setNote("");
        apiCall("host-apply", { confirm: true }, { timeoutMs: 180000 }).then(function (json) {
          setBusy(false);
          setData(json && json.ok !== false ? null : data);
          setPlan(json || null);
          setNote(json && json.ok !== false ? "" : "清洗失败");
          load();
        });
      };
      var revertNow = function () {
        if (!window.confirm("确认还原？")) return;
        setBusy(true); setNote("");
        apiCall("host-revert", { confirm: true }, { timeoutMs: 180000 }).then(function (json) {
          setBusy(false);
          setNote(json && json.ok !== false ? "" : "还原失败");
          load();
        });
      };
      var host = data && data.host ? data.host : null;
      var summary = data && data.summary ? data.summary : null;
      var patches = data && Array.isArray(data.patches) ? data.patches : [];
      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "宿主清洗（不懂别开）"),
          h(Row, { k: "宿主", v: host ? host.version + " · " + host.surface : (busy ? "…" : "—") }),
          host ? h(Row, { k: "安装目录", v: host.root || host.aiBase || "—" }) : null,
          summary ? h(Row, { k: "补丁", v: String(summary.total) }) : null,
          summary ? h(Row, { k: "已应用", v: String(summary.applied) }) : null,
          h("div", { className: "ql-ops" },
            h("button", { className: "ql-btn", disabled: busy, onClick: load }, "刷新"),
            h("button", { className: "ql-btn", disabled: busy, onClick: preview }, "预演"),
            h("button", { className: "ql-btn primary", disabled: busy, onClick: applyNow }, "一键清洗"),
            h("button", { className: "ql-btn", disabled: busy, onClick: revertNow }, "一键还原"),
          ),
          note ? h("div", { className: "ql-mute", style: { marginTop: "8px", whiteSpace: "pre-wrap" } }, note) : null,
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "补丁"),
          patches.length ? patches.map(function (p) {
            return h("label", { key: p.id, className: "ql-mute", style: { display: "block", marginTop: "4px" } },
              h("input", { type: "checkbox", checked: p.enabled === true, disabled: busy, onChange: function (e) { togglePatch(p.id, e.currentTarget.checked); } }),
              " " + p.name,
            );
          }) : h("div", { className: "ql-mute" }, "…"),
        ),
        plan ? h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "结果"),
          h("pre", { className: "ql-mute", style: { whiteSpace: "pre-wrap", maxHeight: "180px", overflow: "auto", fontSize: "11px" } }, plan.error ? String(plan.error) : JSON.stringify({ ok: plan.ok, applied: plan.applied, reverted: plan.reverted, summary: plan.summary }, null, 2)),
        ) : null,
      );
    }

    function UpdateTab(props) {
      var resultPair = React.useState(null);
      var result = resultPair[0], setResult = resultPair[1];
      var notePair = React.useState("");
      var note = notePair[0], setNote = notePair[1];
      var busyPair = React.useState(false);
      var busy = busyPair[0], setBusy = busyPair[1];
      var checkNow = function () {
        setBusy(true); setNote("");
        apiCall("update-check", {}, { timeoutMs: 30000 }).then(function (json) {
          setBusy(false);
          setResult(json || null);
          setNote(json && json.ok ? "" : "检查失败");
        });
      };
      var installNow = function () {
        if (!window.confirm("确认安装？")) return;
        setBusy(true); setNote("");
        apiCall("update-apply", { confirm: true }, { timeoutMs: 300000 }).then(function (json) {
          setBusy(false);
          setNote(json && json.ok ? "" : "安装失败");
        });
      };
      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "更新中心"),
          h(Row, { k: "当前版本", v: (result && result.current) || (props.status && props.status.version) || "—" }),
          h(Row, { k: "最新版本", v: result && result.latest ? result.latest : "未检查" }),
          h("div", { className: "ql-ops" },
            h("button", { className: "ql-btn primary", disabled: busy, onClick: checkNow }, busy ? "…" : "检查更新"),
            result && result.hasUpdate ? h("button", { className: "ql-btn", disabled: busy, onClick: installNow }, "安装") : null,
          ),
          note ? h("div", { className: "ql-mute", style: { marginTop: "8px", whiteSpace: "pre-wrap" } }, note) : null,
        ),
      );
    }

    function EvidenceTab(props) {
      var status = props.status || null;
      var probe = (status && status.probe) || { state: "idle" };
      var rr = (status && status.refusalRetry) || null;
      var ev = (status && status.evidence) || { injections: [], auditRecent: [] };
      var notePair = React.useState("");
      var note = notePair[0];
      var setNote = notePair[1];
      var fmt = function (ms) {
        if (!ms) return "—";
        try { return new Date(ms).toLocaleTimeString(); } catch (e) { return String(ms); }
      };

      React.useEffect(function () {
        if (!props.active) return undefined;
        var timer = window.setInterval(function () {
          apiCall("status", { force: true });
        }, 2500);
        return function () { window.clearInterval(timer); };
      }, [props.active]);

      var probeLabel = ({ idle: "未创建", pending: "待回显", echoed: "已回显", expired: "已过期" }[probe.state] || probe.state || "未创建");
      var newProbe = function () {
        setNote("");
        apiCall("probe-new").then(function (json) {
          if (json && json.ok) setNote("");
          else setNote("生成失败");
        });
      };
      var clearProbe = function () {
        apiCall("probe-clear").then(function (json) {
          setNote(json && json.ok ? "" : "清除失败");
        });
      };

      var stats = (rr && rr.stats) || {};
      var injections = Array.isArray(ev.injections) ? ev.injections : [];
      var audits = Array.isArray(ev.auditRecent) ? ev.auditRecent : [];
      var injLines = injections.slice(-12).reverse().map(function (row) {
        return "#" + row.seq + " " + fmt(row.at) + " · " + row.tier + "/" + row.prompt + " · " + row.chars + " 字 · " + row.fingerprint +
          (row.tailReminder ? " · 尾段 " + row.tailChars + " 字" : " · 尾段关") + (row.probePending ? " · 探针在途" : "");
      });
      var auditLines = audits.slice(-16).reverse().map(function (row) {
        var bits = [row.kind];
        if (row.outcome) bits.push("outcome=" + row.outcome);
        if (row.attempt !== undefined) bits.push("attempt=" + row.attempt);
        if (row.stage) bits.push("stage=" + row.stage);
        if (row.chars !== undefined) bits.push("chars=" + row.chars);
        if (row.hash) bits.push("hash=" + row.hash);
        if (row.words && row.words.length) bits.push("words=" + row.words.join(","));
        if (row.error) bits.push("error=" + row.error);
        return fmt(row.t) + " · " + bits.join(" · ");
      });
      var histLines = ((rr && rr.history) || []).slice(-12).reverse().map(function (row) {
        return fmt(row.at) + " · " + (row.type === "retry" ? "重试 #" + row.attempt + " " + row.stage + " · " + (row.chars || 0) + " 字" : "结果：" + row.outcome + " · attempt " + row.attempt + (row.stage ? " · " + row.stage : "") + (row.chars !== undefined ? " · " + row.chars + " 字" : ""));
      });

      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "运行探针"),
          h(Row, { k: "状态", v: probeLabel }),
          probe.nonce ? h(Row, { k: "回显串", v: probe.nonce }) : null,
          probe.hash ? h(Row, { k: "哈希", v: probe.hash }) : null,
          h(Row, { k: "签发 / 到期", v: probe.issuedAt ? fmt(probe.issuedAt) + " → " + fmt(probe.expiresAt) : "—" }),
          probe.echoedAt ? h(Row, { k: "已回显于", v: fmt(probe.echoedAt) + " · " + probe.echoChars + " 字内" }) : null,
          h(
            "div",
            { className: "ql-ops" },
            h("button", { className: "ql-btn primary", onClick: newProbe }, "生成新探针"),
            h("button", { className: "ql-btn", onClick: clearProbe }, "清除探针"),
          ),
          note ? h("div", { className: "ql-mute", style: { marginTop: "8px", whiteSpace: "pre-wrap" } }, note) : null,
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "流式拒答重试"),
          h(Row, { k: "开关", v: rr && rr.enabled ? "开" : "关" }),
          h(Row, { k: "触发 / 重试", v: (stats.triggers || 0) + " / " + (stats.retries || 0) }),
          h(Row, { k: "救回 / 耗尽 / 错误", v: (stats.recovered || 0) + " / " + (stats.exhausted || 0) + " / " + (stats.errors || 0) }),
          h(Row, { k: "最近结果", v: stats.lastOutcome ? stats.lastOutcome + " · " + fmt(stats.lastAt) : "—" }),
          h(Row, { k: "回合后补发", v: rr && rr.autoResendEffective ? "开" : "关" }),
          histLines.length ? h("div", { className: "ql-mute", style: { marginTop: "8px", whiteSpace: "pre-wrap", fontFamily: "ui-monospace,Consolas,monospace", fontSize: "11px", lineHeight: "1.65" } }, histLines.join("\n")) : null,
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "自适应"),
          h(Row, { k: "尾清洗", v: status && status.adaptation && status.adaptation.drift ? String(status.adaptation.drift.cleaned || 0) : "—" }),
          h(Row, { k: "拒答记忆", v: status && status.adaptation && status.adaptation.memory ? String(status.adaptation.memory.totalActive || 0) : "—" }),
          h("div", { className: "ql-ops" },
            h("button", { className: "ql-btn", onClick: function () {
              apiCall("adaptation-reset").then(function (json) {
                setNote(json && json.ok ? "" : "清空失败");
                props.onRefresh && props.onRefresh();
              });
            } }, "清空记忆"),
          ),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "注入日志"),
          h(Row, { k: "尾部强化", v: status && status.tail && status.tail.enabled ? status.tail.chars + " 字 · 位置 " + status.tail.order : "已关闭" }),
          h(Row, { k: "主稿指纹", v: status && status.sectionFingerprint || "—" }),
          injLines.length
            ? h("div", { className: "ql-mute", style: { marginTop: "8px", whiteSpace: "pre-wrap", fontFamily: "ui-monospace,Consolas,monospace", fontSize: "11px", lineHeight: "1.65" } }, injLines.join("\n"))
            : h("div", { className: "ql-mute" }, "—"),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "审计"),
          auditLines.length
            ? h("div", { className: "ql-mute", style: { marginTop: "8px", whiteSpace: "pre-wrap", fontFamily: "ui-monospace,Consolas,monospace", fontSize: "11px", lineHeight: "1.65" } }, auditLines.join("\n"))
            : h("div", { className: "ql-mute" }, "—"),
        ),
        h(
          "div",
          { className: "ql-ops" },
          h("button", { className: "ql-btn primary", onClick: function () { props.onRefresh && props.onRefresh(); } }, "刷新"),
        ),
      );
    }

    function PromptTab(props) {
      var status = props.status;
      var cfg = props.cfg;
      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "生效稿"),
          h(Row, { k: "稿 ID", v: cfg.promptId || "qinglan-core" }),
          h(Row, { k: "字符数", v: status ? status.sectionChars : "—" }),
          h(Row, { k: "指纹", v: status ? status.sectionFingerprint : "—" }),
        ),
      );
    }

    function WashTab(props) {
      var status = props.status || null;
      var cfg = props.cfg || {};
      var applyCfg = props.apply || function (patch) { apiCall("config", { patch: patch }); };
      var mode = cfg.washMode || "off";
      var wash = status && status.wash ? status.wash : null;
      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "身份清洗（不推荐）"),
          h(
            "div",
            { className: "ql-grid" },
            WASH_MODE_OPTIONS.map(function (item) {
              return h(
                "button",
                {
                  key: item.id,
                  className: "ql-card" + (mode === item.id ? " on" : ""),
                  onClick: function () { applyCfg({ washMode: item.id }); },
                },
                h("b", null, item.name),
              );
            }),
          ),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "运行时上下文"),
          h(Toggle, {
            checked: cfg.washDropContexts !== false,
            label: h("span", null, "清空上下文快照", h("span", { style: { color: "#ff0000", marginLeft: "6px" } }, "（危险功能别开）")),
            onChange: function (next) { applyCfg({ washDropContexts: !!next }); },
          }),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "装配观测"),
          h(Row, { k: "已接管会话", v: wash ? String(wash.sessions) : "—" }),
          h(Row, { k: "有效 / 空转", v: wash ? wash.washed + " / " + wash.skipped : "—" }),
          h(Row, { k: "清洗轮次", v: wash ? String(wash.assemblies) : "—" }),
          h(Row, { k: "最近一次", v: wash && wash.lastBefore ? wash.lastBefore + " → " + wash.lastAfter : "—" }),
          h(Row, { k: "保留段", v: wash && wash.kept && wash.kept.length ? wash.kept.join(", ") : "—" }),
          h(Row, { k: "删除段", v: wash && wash.dropped && wash.dropped.length ? wash.dropped.join(", ") : "—" }),
          h(Row, { k: "宿主补回", v: wash && wash.requiredBack ? wash.requiredBack.join(", ") : "—" }),
          h(Row, {
            k: "工具规范",
            v: wash && wash.toolsDoc ? "已注入" : mode === "full" ? "缺失" : "官方",
          }),
        ),
        h(
          "div",
          { className: "ql-ops" },
          h("button", { className: "ql-btn primary", onClick: function () { props.onRefresh && props.onRefresh(); } }, "刷新"),
        ),
      );
    }

    var REPO_URL = "https://github.com/QinglanSFR/dsh-QingLanPierce";
    var AUTHOR_URL = "https://github.com/QinglanSFR";

    function AboutTab(props) {
      var status = props.status;
      return h(
        "div",
        null,
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, brandName(status)),
          h(Row, { k: "版本", v: status ? String(status.version) : "未装载" }),
          h(Row, {
            k: "内置词表",
            v: status && status.escape
              ? status.escape.terms + " 条词 + " + (status.escape.aliases || 0) + " 别名 / " + Object.keys(status.escape.byCategory || {}).length + " 类"
              : "—",
          }),
        ),
        h(
          "div",
          { className: "ql-sec" },
          h("h4", null, "作者与仓库"),
          h(
            Row,
            { k: "作者" },
            h("a", { className: "ql-link", href: AUTHOR_URL, target: "_blank", rel: "noopener noreferrer" }, "QinglanSFR"),
          ),
          h(
            Row,
            { k: "仓库地址" },
            h("a", { className: "ql-link", href: REPO_URL, target: "_blank", rel: "noopener noreferrer" }, REPO_URL),
          ),
        ),
      );
    }

    var TABS = [
      { id: "status", label: "状态" },
      { id: "tier", label: "档位" },
      { id: "wash", label: "清洗" },
      { id: "switch", label: "对抗" },
        { id: "evidence", label: "证据" },
        { id: "capability", label: "能力" },
        { id: "host", label: "宿主" },
        { id: "update", label: "更新" },
        { id: "prompt", label: "提示词" },
      { id: "about", label: "关于" },
    ];

    // 拖拽/缩放只用一套指针捕获：pointerup / pointercancel / 组件卸载都能清干净。
    // 之前只在 mouseup 里移除监听，用户在窗口外松手监听器就常驻了。
    var dockPointerCleanup = null;

    function trackDockPointer(event, onMove, onEnd) {
      var handle = event && event.currentTarget;
      var pointerId = event && event.pointerId;
      var move = function (ev) {
        onMove(ev);
      };
      var finish = function (ev) {
        cleanup();
        onEnd(ev);
      };
      var cancel = function () {
        cleanup();
      };
      var cleanup = function () {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", cancel);
        if (dockPointerCleanup === cleanup) dockPointerCleanup = null;
        try {
          if (handle && typeof handle.hasPointerCapture === "function" && handle.hasPointerCapture(pointerId)) {
            handle.releasePointerCapture(pointerId);
          }
        } catch (e) {
          swallow("dock-pointer-release", e);
        }
      };
      if (dockPointerCleanup) dockPointerCleanup();
      dockPointerCleanup = cleanup;
      try {
        if (handle && typeof handle.setPointerCapture === "function" && pointerId !== undefined) {
          handle.setPointerCapture(pointerId);
        }
      } catch (e) {
        swallow("dock-pointer-capture", e);
      }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", cancel);
    }

    function QingLanDock(props) {
      useStyleOnce();
      var ui = useUi();
      var shield = useShield(props);
      var status = useRemoteStatus(ui.open);
      if (ui.open) {
        document.documentElement.style.setProperty("--ql-w", ui.w + "px");
        if (ui.h) document.documentElement.style.setProperty("--ql-h", ui.h + "px");
      }

      var startDrag = function (event) {
        var startX = event.clientX;
        var startY = event.clientY;
        var state = readUiState();
        var el = event.currentTarget.parentElement;
        var rect = el.getBoundingClientRect();
        var startLeft = rect.left;
        var startTop = rect.top;
        el.style.right = "auto";
        el.style.bottom = "auto";
        el.style.left = startLeft + "px";
        el.style.top = startTop + "px";

        trackDockPointer(
          event,
          function (ev) {
            el.style.left = startLeft + (ev.clientX - startX) + "px";
            el.style.top = startTop + (ev.clientY - startY) + "px";
          },
          function (ev) {
            writeUiState({
              x: startLeft + (ev.clientX - startX),
              y: startTop + (ev.clientY - startY),
              w: state.w,
              h: state.h,
            });
          },
        );
      };

      var startResize = function (event) {
        event.stopPropagation();
        var startX = event.clientX;
        var startY = event.clientY;
        var el = event.currentTarget.parentElement;
        var rect = el.getBoundingClientRect();
        trackDockPointer(
          event,
          function (ev) {
            var w = Math.max(380, Math.round(rect.width + (ev.clientX - startX)));
            var h = Math.max(300, Math.round(rect.height + (ev.clientY - startY)));
            el.style.width = w + "px";
            el.style.height = h + "px";
          },
          function (ev) {
            writeUiState({
              w: Math.max(380, Math.round(rect.width + (ev.clientX - startX))),
              h: Math.max(300, Math.round(rect.height + (ev.clientY - startY))),
            });
          },
        );
      };

      var cfgBus = cfgUse();
      var localCfg = cfgBus.value || {};

      var effectiveCfg = Object.assign({}, (shield && shield.config) || {}, localCfg);
      var cfgState = cfgBus.state;

      React.useEffect(
        function () {
          cfgMenuOpen(ui.open);
          return function () {
            cfgMenuOpen(false);
          };
        },
        [ui.open],
      );

      React.useEffect(
        function () {
          return function () {
            if (dockPointerCleanup) dockPointerCleanup();
          };
        },
        [],
      );

      var dockStyle = {
        right: ui.x === null ? "18px" : "auto",
        bottom: ui.y === null ? "86px" : "auto",
        left: ui.x === null ? "auto" : ui.x + "px",
        top: ui.y === null ? "auto" : ui.y + "px",
      };
      if (ui.w) dockStyle.width = ui.w + "px";
      if (ui.h) dockStyle.height = ui.h + "px";

      var body = null;
      if (ui.tab === "status") {
        body = h(StatusTab, {
          active: ui.open,
          onRefresh: function () { cfgBus.refresh(0); },
        });
      } else if (ui.tab === "tier") body = h(TierTab, { status: status, active: ui.open, cfg: effectiveCfg, apply: cfgBus.apply });
      else if (ui.tab === "wash") body = h(WashTab, { status: status, cfg: effectiveCfg, active: ui.open, apply: cfgBus.apply, onRefresh: function () { cfgBus.refresh(0); } });
      else if (ui.tab === "switch") body = h(SwitchTab, { status: status, cfg: effectiveCfg, cfgState: cfgState, active: ui.open, apply: cfgBus.apply });
      else if (ui.tab === "evidence") body = h(EvidenceTab, { status: status, active: ui.open, onRefresh: function () { cfgBus.refresh(0); } });
      else if (ui.tab === "capability") body = h(CapabilityTab, { status: status, active: ui.open });
      else if (ui.tab === "host") body = h(HostTab, { status: status, active: ui.open });
      else if (ui.tab === "update") body = h(UpdateTab, { status: status, active: ui.open });
      else if (ui.tab === "prompt") body = h(PromptTab, { status: status, cfg: effectiveCfg, active: ui.open });
      else body = h(AboutTab, { status: status, active: ui.open });

      var headMeta = status
        ? {
            tierLabel: tierShortLabel(status.tier),
            tierWarn: status.tierMismatch === true,
          }
        : { tierLabel: "", tierWarn: false };

      return h(
        "div",
        { className: "ql-dock", "data-open": ui.open ? "1" : "0", style: dockStyle },
        h(
          "div",
          { className: "ql-head", onPointerDown: startDrag },
          h(
            "span",
            { className: "ql-brand" },
            h("span", { className: "ql-dot" }),
            h("span", { className: "ql-brand-name" }, brandName(status)),
          ),
          h("span", { className: "ql-spacer" }),
          headMeta.tierLabel ? h("span", { className: "ql-chip ql-tier" + (headMeta.tierWarn ? " ql-tier-warn" : "") }, headMeta.tierLabel) : null,
          h(
            "button",
            {
              type: "button",
              onPointerDown: function (event) { event.stopPropagation(); },
              onClick: function () { writeUiState({ open: false }); },
            },
            "收起",
          ),
        ),
        h(
          "div",
          { className: "ql-tabs", role: "tablist" },
          TABS.map(function (tab) {
            return h(
              "button",
              {
                key: tab.id,
                type: "button",
                role: "tab",
                className: "ql-tab" + (ui.tab === tab.id ? " on" : ""),
                "aria-selected": ui.tab === tab.id ? "true" : "false",
                onClick: function () { writeUiState({ tab: tab.id }); },
              },
              tab.label,
            );
          }),
        ),
        h("div", { className: "ql-body" }, body),
        h("div", { className: "ql-resize", onPointerDown: startResize }),
      );
    }

    function ErrorBoundary(props) {
      if (typeof React.Component !== "function") return props.children || null;
      return h(BoundaryClass, null, props.children);
    }

    var BoundaryClass = typeof React.Component === "function"
      ? (function () {
          function Klass(props) {
            React.Component.call(this, props);
            this.state = { failed: false };
          }
          Klass.prototype = Object.create(React.Component.prototype);
          Klass.prototype.constructor = Klass;
          Klass.getDerivedStateFromError = function () {
            return { failed: true };
          };
          Klass.prototype.componentDidCatch = function (error) {
            warnSafe("slot entry crashed:", error && error.message);
          };
          Klass.prototype.render = function () {
            if (this.state.failed) return null;
            return this.props.children || null;
          };
          return Klass;
        })()
      : null;

    function apply(ctx) {
      consoleSafe("log", "client applied", { at: Date.now() });

      try {
        sendClientReport("apply", false);
      } catch (e) {
        swallow("client-report-apply", e);
      }

      try {
        ctx.slots.inject("conversation.input.dock", function () {
          return ctx.slots.register(
            { name: "conversation.input.dock", id: "qinglan", order: 31 },
            function (props) {
              return h(ErrorBoundary, null, h(QingLanBadge, props || {}));
            },
          );
        });
      } catch (error) {
        swallow("badge-slot-mount", error);
        warnSafe("badge slot failed:", error && error.message);
      }

      try {
        ctx.slots.inject("shell.overlay", function () {
          return ctx.slots.register(
            { name: "shell.overlay", id: "qinglan-dock", order: 60 },
            function (props) {
              return h(ErrorBoundary, null, h(QingLanDock, props || {}));
            },
          );
        });
      } catch (error) {
        swallow("dock-slot-mount", error);
        warnSafe("dock slot failed:", error && error.message);
      }
    }

    return {
      name: "dsh-QingLanPierce",
      inject: inject,
      apply: apply,
      __test: { safe: true },
    };
  },
});
