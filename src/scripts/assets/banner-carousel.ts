// @ts-nocheck —— legacy 手写脚本迁入源码目录（保持 ES5 原样，不做类型改造）
// Banner 多图轮播：切换动画（fade/slide）、指示点、停留定时器、预加载、屏幕外暂停。
// 配置来自 window.__themeConfig（Layout 注入）；切换时长走 CSS
// transition（--dur-banner-transition 随动画档位注入），停留时长独立读
// style.bannerStyle.carousel.dwellMs（不随档位）。移动端独立来源开启时双容器
// （#banner / #banner-mobile）各自独立初始化；隐藏容器的 IntersectionObserver 自然
// 暂停定时器，无需跨容器联动；首图 lazy 在容器被 CSS 显示后立即加载。
// 预取固定 1 张且推迟到 requestIdleCallback（兜底 setTimeout），不占首帧 LCP 带宽。
import { getThemeConfig } from "../../utils/theme-config";

(function () {
  // 本脚本会被 SwupScriptsPlugin 在每次换页时克隆重执行，而 #banner 位于
  // Layout（Swup 容器外）跨页面持久——不守卫则每次换页叠加一套定时器链 +
  // IO 观察器 + 监听器（N 次换页 = N 倍开销），与 wave.js 同模式。
  if (window.__etherealBannerCarouselBound) return;
  window.__etherealBannerCarouselBound = true;

  var containers = [];
  var c1 = document.getElementById("banner");
  var c2 = document.getElementById("banner-mobile");
  if (c1) containers.push(c1);
  if (c2) containers.push(c2);

  // 配置统一由 utils/theme-config.ts 读取（只读 window.__themeConfig）
  var cfg = getThemeConfig();
  var bannerCfg =
    cfg && cfg.style && cfg.style.bannerStyle ? cfg.style.bannerStyle : null;
  var carouselCfg = bannerCfg && bannerCfg.carousel ? bannerCfg.carousel : {};
  var effect = carouselCfg.effect === "slide" ? "slide" : "fade";
  var showDots = carouselCfg.dots !== false;
  var preloadCount = parseInt(carouselCfg.preloadCount, 10);
  if (isNaN(preloadCount) || preloadCount < 0) preloadCount = 1;
  // 前端硬上限 1 张（后台 preloadCount 填更大也按 1 处理，0 保留「不预取」）：
  // 轮播常配外链随机图（如 t.alcy.cc 一类接口），这类图不可缓存、体积不可控，
  // 多预取 = 多下载；且与首帧 LCP 图同一时间窗发请求会直接抢带宽、抬升 LCP。
  preloadCount = preloadCount > 0 ? 1 : 0;

  function initBannerCarousel(carousel) {
    // 单图/视频模式下 #banner 存在但无 .banner-slide，slides 为空即早退
    var slides = carousel.querySelectorAll(".banner-slide");
    if (slides.length === 0) return;

    // 同一链接出现多次（如随机图 API）时浏览器按 URL 缓存、各实例会显示同一张图：从第二次
    // 出现起给 src 追加唯一令牌（_r=索引+随机串），首次实例保持原样（不打断 eager 首图）。
    var srcSeen = {};
    for (var i = 0; i < slides.length; i++) {
      var slideEl = slides[i];
      if (srcSeen[slideEl.src]) {
        var sep = slideEl.src.indexOf("?") >= 0 ? "&" : "?";
        slideEl.src =
          slideEl.src +
          sep +
          "_r=" +
          i +
          "_" +
          Math.random().toString(36).slice(2);
      } else {
        srcSeen[slideEl.src] = true;
      }
    }

    var count = slides.length;
    var index = 0;
    var timer = null;
    var cleanupTimer = null; // 切换后的幻灯片清理定时器（快速连点时不累积）
    var visible = true;
    var dotsWrap = null;

    function readCssVar(name) {
      var v = getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .trim();
      if (!v) return null;
      var num = parseFloat(v);
      if (isNaN(num)) return null;
      // Chrome 会把自定义属性里的时长规范化为秒（5000ms → "5s"），
      // 直接 parseFloat 会得到 5（当作毫秒），导致轮播 5ms 就切换。
      // 按单位换算：以 ms 结尾按毫秒计，否则按秒换算成毫秒。
      return /ms$/.test(v) ? num : num * 1000;
    }

    function transitionMs() {
      return readCssVar("--dur-banner-transition") || 700;
    }

    // 停留时长独立配置：读取 style.bannerStyle.carousel.dwellMs 设置项（ms），
    // 不随动画速度档位变化；切换动画时长仍跟随档位（--dur-banner-transition）
    function dwellMs() {
      var d = parseInt(carouselCfg.dwellMs, 10);
      return isNaN(d) || d <= 0 ? 5000 : d;
    }

    function updateDots() {
      if (!dotsWrap) return;
      for (var i = 0; i < dotsWrap.children.length; i++) {
        var on = i === index;
        dotsWrap.children[i].classList.toggle("bg-white/80", on);
        dotsWrap.children[i].classList.toggle("bg-white/40", !on);
        dotsWrap.children[i].setAttribute(
          "aria-current",
          on ? "true" : "false",
        );
      }
    }

    function buildDots() {
      if (!showDots || count < 2) return;
      dotsWrap = document.createElement("div");
      // 双容器各自带指示点，id 需唯一（carousel 容器 id 为 banner/banner-mobile）
      dotsWrap.id =
        carousel.id === "banner-mobile"
          ? "banner-mobile-carousel-dots"
          : "banner-carousel-dots";
      dotsWrap.className =
        "pointer-events-auto absolute bottom-24 right-4 z-20 flex items-center gap-2";
      for (var i = 0; i < count; i++) {
        (function (idx) {
          var dot = document.createElement("button");
          dot.type = "button";
          dot.className =
            "h-2 w-2 rounded-full bg-white/40 transition-colors duration-[var(--dur-banner-transition,700ms)] hover:bg-white/70";
          dot.setAttribute("aria-label", "切换到第 " + (idx + 1) + " 张");
          dot.addEventListener("click", function () {
            stop();
            // 点击当前活动指示点：go(idx) 会因 i === index 提前返回，
            // 需显式重启停留定时器，否则轮播永久停转
            if (idx === index) {
              start();
            } else {
              go(idx);
            }
          });
          dotsWrap.appendChild(dot);
        })(i);
      }
      carousel.appendChild(dotsWrap);
    }

    // 等首图加载完全后再开始计时轮换，避免首图未就绪就被切走。load 后 start；error 也放行
    //（naturalWidth 恒 0，不能再走 start 重挂监听），避免加载失败导致轮播永久停转。
    function firstImgReady() {
      var el = slides[0];
      return !el || (el.complete && el.naturalWidth > 0);
    }

    function start() {
      if (timer !== null || !visible || count < 2) return;
      if (index === 0 && !firstImgReady()) {
        slides[0].addEventListener("load", start, { once: true });
        slides[0].addEventListener("error", startAfterFirstImgError, {
          once: true,
        });
        return;
      }
      timer = setTimeout(next, dwellMs());
    }

    function startAfterFirstImgError() {
      if (timer !== null || !visible || count < 2) return;
      timer = setTimeout(next, dwellMs());
    }

    function stop() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    // 切换：fade 新图淡入盖旧图；slide 旧图左移、新图右入。display:none 无法过渡，先加
    // visible + 强制重排、再加 active 驱动过渡；slide 时新图须一开始完全不透明（只保留
    // transform 过渡），否则滑动中会透出背景底色。
    function go(i) {
      if (i === index || count < 2) return;
      i = ((i % count) + count) % count;
      var from = slides[index];
      var to = slides[i];
      if (!from || !to) return;
      var dur = transitionMs();
      to.classList.add("visible");
      if (effect === "slide") {
        // 只过渡 transform，opacity 直接置 1：滑动模式不做透明度淡入
        to.style.transition = "transform " + dur + "ms ease";
        to.style.opacity = "1";
        to.style.transform = "translateX(100%)";
        from.style.transform = "translateX(-100%)";
      }
      void to.offsetWidth;
      if (effect === "slide") {
        to.style.transform = "translateX(0)";
      }
      to.classList.add("active");
      index = i;
      stop();
      if (cleanupTimer !== null) clearTimeout(cleanupTimer);
      cleanupTimer = setTimeout(function () {
        cleanupTimer = null;
        for (var j = 0; j < count; j++) {
          if (j !== index) {
            slides[j].classList.remove("active", "visible");
            slides[j].style.transform = "";
            slides[j].style.opacity = "";
            slides[j].style.transition = "";
          }
        }
        // 预加载窗口跟随 index 滚动：其余幻灯片为 loading=lazy +
        // display:none（浏览器不下载），不及时预加载会在轮播切到
        // 第 3+ 张时现场拉取导致空白。预取本身走空闲调度（见 schedulePreload）
        schedulePreload();
        updateDots();
        start();
      }, dur + 50);
      updateDots();
    }

    function next() {
      go(index + 1);
    }

    // 预加载当前图之后的 N 张（N 恒为 1，见上方 preloadCount 硬上限）：new Image
    // 绕过 loading=lazy 直接入缓存。
    // 首帧让路：预取统一推迟到 requestIdleCallback（不支持则 setTimeout 1200ms），
    // 首帧 / 当前正在显示的幻灯片本来就在 DOM 里（可能还在下载），跳过不重复预取——
    // 否则会为同一 URL 再发一次请求，等于把 LCP 图挤到后面。
    // preloaded 去重：同一 src 只预加载一次，避免轮播切换时反复创建 Image 对象
    var preloaded = {};
    var preloadScheduled = false;
    var preloadHandle = null;
    var idleSupported = typeof window.requestIdleCallback === "function";
    var IDLE_PRELOAD_FALLBACK_MS = 1200;

    // 空闲预取调度：同一窗口内只排一次（快速连点/换页不叠加定时器），
    // 排队期间又发生切换也无需重排——runPreload 执行时按当时的 index 取图。
    function schedulePreload() {
      if (preloadCount <= 0 || preloadScheduled) return;
      preloadScheduled = true;
      preloadHandle = idleSupported
        ? window.requestIdleCallback(runPreload, { timeout: 2000 }) // 兜底：空闲长期不来也必定执行
        : setTimeout(runPreload, IDLE_PRELOAD_FALLBACK_MS);
    }

    // 隐藏/离屏时取消排队中的预取：不得在被要求「隐藏端不下载」时反而发起请求
    function cancelPreload() {
      if (!preloadScheduled) return;
      if (idleSupported) window.cancelIdleCallback(preloadHandle);
      else clearTimeout(preloadHandle);
      preloadScheduled = false;
      preloadHandle = null;
    }

    function runPreload() {
      preloadScheduled = false;
      preloadHandle = null;
      preload();
    }

    function preload() {
      if (preloadCount <= 0) return;
      for (var k = 1; k <= preloadCount; k++) {
        var s = slides[(index + k) % count];
        // 当前正在显示的一张（首帧或刚切过来的那张）已在 DOM/在途，跳过
        if (!s || s === slides[index] || s.classList.contains("active"))
          continue;
        if (preloaded[s.src]) continue;
        preloaded[s.src] = true;
        var img = new Image();
        img.src = s.src;
      }
    }

    // 屏幕外暂停定时器（wave 同构：rootMargin 100px + visibilitychange）。隐藏容器 IO 报
    // isIntersecting=false 自然暂停；resume 额外校验 offsetParent：隐藏容器重新可见时也会
    // 收到 visibilitychange，不加校验会在隐藏状态下启动定时器。
    function resume() {
      visible = true;
      if (carousel.offsetParent !== null) {
        // 回到视口后重新排队预取（pause 已取消排队中的那一张）
        schedulePreload();
        start();
      }
    }

    function pause() {
      visible = false;
      stop();
      // 离屏/隐藏时不得为下一张图发请求（隐藏端不下载），排队中的预取一并取消
      cancelPreload();
    }

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) pause();
      else resume();
    });

    if ("IntersectionObserver" in window) {
      var observer = new IntersectionObserver(
        function (entries) {
          if (entries[0].isIntersecting) resume();
          else pause();
        },
        { rootMargin: "100px" },
      );
      observer.observe(carousel);
    }

    buildDots();
    updateDots();
    // 初始预加载/计时以容器可见为前提（offsetParent 门控）：new Image 预加载会绕过
    // loading=lazy 直接下载、违反「隐藏端不下载」；激活后 IO → resume 启动。
    if (carousel.offsetParent !== null) {
      schedulePreload();
      start();
    }
  }

  for (var ci = 0; ci < containers.length; ci++) {
    initBannerCarousel(containers[ci]);
  }
})();
