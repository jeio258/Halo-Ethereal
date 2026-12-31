// @ts-nocheck —— 从 Layout.astro 的 <head> 内联启动脚本原样迁入的纯客户端逻辑：
// 全局取词助手、腾讯位置服务 JSONP 与 IP 定位缓存、大数格式化。不含任何 Thymeleaf
// 插值（th:inline / /*[[...]]*/）与构建期注入常量，故可外链为经典脚本。
//
// 执行时机：Layout.astro 以同步 <script src> 在 head 原位置引入（不能改 defer——
// 解析期就有消费方，见 Layout.astro 引入处注释）。产物由 scripts/build-assets.mjs
// 编译为 public/assets/boot.js，源码改动后随构建自动更新。
//
// 全局 i18n 助手（单一来源）：供各页面内联脚本与 Svelte 组件共用，
// 避免多处重复实现（历史各脚本自带的 t() 已陆续收敛到此）。
(function () {
  // 词条可用性判定（全站唯一一处）：
  //  · 未命中 → Thymeleaf 原样输出 ??key_locale??（messages 里没有该 key）
  //  · 内联语法未被解析 → 值里残留 #{...}
  // 两种情况都必须回落调用方兜底文案，否则界面直接把占位符显示给访客
  var usableMessage = function (value) {
    if (!value) return false;
    if (value.indexOf("#{") !== -1) return false;
    if (value.charAt(0) === "?" && value.slice(-2) === "??") return false;
    return true;
  };
  var read = function (key, fallback) {
    var res = window.i18nResources || {};
    var value = res[key];
    return usableMessage(value) ? value : fallback;
  };
  // 取词函数唯一出口：window.__t（内联脚本与打包脚本共用这一份实现）
  window.__t = read;
  // 语言标签归一化：zh-tw/zh-hant → zh-TW，zh* → zh-CN，其余 → en
  window.__etherealLangTag = function (lang) {
    var l = String(lang || "").toLowerCase();
    if (l.indexOf("zh-tw") !== -1 || l.indexOf("zh-hant") !== -1) {
      return "zh-TW";
    }
    if (l.indexOf("zh") === 0) return "zh-CN";
    return "en";
  };
  // 写入 language cookie（前台切换 / 默认语言引导共用同一格式）
  window.__etherealSetLanguage = function (lang) {
    document.cookie =
      "language=" + lang + "; path=/; max-age=31536000; samesite=Lax";
  };
  // 腾讯位置服务共享能力：JSONP 通道与 IP 定位缓存（adcode + ad_info）由
  // 天气小组件与欢迎弹窗共用——两者原本各写一份逐行相同的实现，且共用同一个
  // sessionStorage key，收敛到此才能保证读写语义（TTL / 过期清理）一致。
  // 腾讯该 API 无 CORS 头，浏览器 fetch 会被拦，JSONP 是纯前端唯一通道。
  var TENCENT_BASE = "https://apis.map.qq.com/ws";
  var TENCENT_IP_KEY = "weather_ip_cache";
  var TENCENT_IP_TTL = 4 * 60 * 60 * 1000;
  var jsonpSeq = 0;
  window.__etherealTencent = {
    base: TENCENT_BASE,
    ipKey: TENCENT_IP_KEY,
    jsonp: function (url) {
      return new Promise(function (resolve, reject) {
        var cbName = "__ethereal_tencent_cb_" + ++jsonpSeq;
        var sep = url.indexOf("?") === -1 ? "?" : "&";
        var script = document.createElement("script");
        var timer;
        function cleanup() {
          clearTimeout(timer);
          try {
            delete window[cbName];
          } catch (e) {
            window[cbName] = undefined;
          }
          if (script.parentNode) script.parentNode.removeChild(script);
        }
        timer = setTimeout(function () {
          reject(new Error("JSONP timeout"));
          cleanup();
        }, 10000);
        script.onerror = function () {
          reject(new Error("JSONP request failed"));
          cleanup();
        };
        window[cbName] = function (data) {
          resolve(data);
          cleanup();
        };
        script.src = url + sep + "callback=" + cbName;
        document.head.appendChild(script);
      });
    },
    // 过期项顺手清掉，避免 sessionStorage 里堆无效条目
    readIp: function () {
      try {
        var raw = sessionStorage.getItem(TENCENT_IP_KEY);
        if (!raw) return null;
        var d = JSON.parse(raw);
        if (Date.now() - d.t > TENCENT_IP_TTL) {
          sessionStorage.removeItem(TENCENT_IP_KEY);
          return null;
        }
        return d;
      } catch (e) {
        return null;
      }
    },
    writeIp: function (adcode, adInfo) {
      try {
        sessionStorage.setItem(
          TENCENT_IP_KEY,
          JSON.stringify({
            adcode: String(adcode || ""),
            ad_info: adInfo || null,
            t: Date.now(),
          }),
        );
      } catch (e) {}
    },
  };
  // 共享请求层：单次 8s 超时 + 非 2xx 判失败。天气、欢迎弹窗等所有前端外部请求
  // 都走这一份实现，避免各组件各写一套「超时/状态码/JSON 解析」规则而彼此漂移。
  window.__etherealHttp = {
    json: function (url) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () {
        ctrl.abort();
      }, 8000);
      function done() {
        clearTimeout(timer);
      }
      return fetch(url, { signal: ctrl.signal }).then(
        function (res) {
          if (!res.ok) {
            done();
            throw new Error("HTTP " + res.status);
          }
          return res.json().then(
            function (json) {
              done();
              return json;
            },
            function (err) {
              done();
              throw err;
            },
          );
        },
        function (err) {
          done();
          throw err;
        },
      );
    },
  };
  // 共享 IP 定位：腾讯链路（需 Key）与免 Key 双源链路各一份实现，
  // 天气小组件与欢迎弹窗共用——两处此前各写一份，行为迟早不一致。
  // 免 Key 链路的并发去重：天气小组件与欢迎弹窗各自会发起一次，命中同一个 promise
  // 只走一轮外部请求（uapis 探测 + 兜底 ipwho.is）。结果缓存 10 分钟，覆盖同一次
  // 访问里先后发起的调用；失败不缓存，调用方可重试。
  var ipLocatePending = null;
  var ipLocateAt = 0;
  var IP_LOCATE_TTL = 600000;
  window.__etherealGeo = {
    // 腾讯 IP 定位（JSONP，需 Key），成功返回 ad_info（含 nation/province/city/district/adcode）
    tencentAdInfo: async function (key) {
      if (!key || !window.__etherealTencent) {
        throw new Error("tencent ip unavailable");
      }
      var data = await window.__etherealTencent.jsonp(
        window.__etherealTencent.base +
          "/location/v1/ip?key=" +
          key +
          "&output=jsonp",
      );
      var info =
        data && data.status === 0 && data.result && data.result.ad_info;
      if (!info) throw new Error("tencent ip miss");
      return info;
    },
    // 免 Key IP 定位（uapis → ipwho.is 双源），返回经纬度与地名。
    // 主源 uapis.cn 只有 A 记录，物理上只能走 IPv4——双栈网络里浏览器优先 IPv6，
    // 而运营商 IPv6 前缀在 IP 库中常被登记成骨干节点（实测电信 240e:: → 北京），
    // 会导致定位错城市；同时它的 region 已是中文（"中国 广西 崇左"），省掉回译请求。
    // 兜底 ipwho.is 返回英文城市名，仍用 open-meteo geocoding 回译中文（回译失败保留原名）。
    // 主源限流为 4 次/秒、1500 积分/月（按访客 IP 计），超额返回 429 时自动落到兜底。
    // 并发调用共用同一个 promise。
    ipLocate: function () {
      if (ipLocatePending && Date.now() - ipLocateAt < IP_LOCATE_TTL) {
        return ipLocatePending;
      }
      var pending = (async function () {
        async function fromIp(url, read) {
          var j = await window.__etherealHttp.json(url);
          var loc = read(j);
          if (!loc || loc.lat == null || loc.lon == null) {
            throw new Error("ip geo miss");
          }
          return loc;
        }
        var loc;
        try {
          // 主源：region 形如 "中国 广西 崇左"，取末段为城市名；已是中文，无需回译
          var md = await window.__etherealHttp.json(
            "https://uapis.cn/api/v1/network/myip",
          );
          // 去掉国家名，剩下的末段即城市（直辖市如「中国 北京 北京」也成立）；
          // 只剩国家名时视为未知城市，交给调用方显示「当前位置」
          var parts = String((md && md.region) || "")
            .trim()
            .split(/\s+/)
            .filter(function (t) {
              return t && t !== "中国" && t !== "China";
            });
          var cnCity = parts.length ? parts[parts.length - 1] : "";
          if (!md || md.latitude == null || md.longitude == null) {
            throw new Error("uapis geo miss");
          }
          loc = { lat: md.latitude, lon: md.longitude, city: cnCity };
          return loc;
        } catch (e) {
          loc = await fromIp("https://ipwho.is/", function (j) {
            if (!j || !j.success) return null;
            return {
              lat: j.latitude,
              lon: j.longitude,
              city: j.city || j.region || "",
            };
          });
        }
        if (!loc.city) return loc;
        try {
          var g = await window.__etherealHttp.json(
            "https://geocoding-api.open-meteo.com/v1/search?name=" +
              encodeURIComponent(loc.city) +
              "&count=1&language=zh&format=json",
          );
          var hit = g && g.results && g.results[0];
          if (hit && hit.name) loc.name = hit.name;
        } catch (e) {}
        return loc;
      })();
      ipLocateAt = Date.now();
      // 失败不缓存，调用方重试时重新发起
      ipLocatePending = pending.catch(function (e) {
        ipLocatePending = null;
        ipLocateAt = 0;
        throw e;
      });
      return ipLocatePending;
    },
  };
  // 大数格式化：中文站以「万」为单位（÷10000），英文站以 k 为单位（÷1000）
  window.__etherealBigNum = function (num, unitKey, unitFallback) {
    var unit = read(unitKey, unitFallback || "k");
    var divisor = unit === "k" ? 1000 : 10000;
    return (num / divisor).toFixed(1).replace(/\.0$/, "") + unit;
  };
})();
