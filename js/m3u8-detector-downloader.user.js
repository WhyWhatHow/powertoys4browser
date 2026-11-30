// ==UserScript==
// @name         m3u8-Detector_Downloader
// @name:zh-CN   m3u8视频侦测下载器
// @name:zh-TW   m3u8視頻偵測下載器
// @name:en      M3U8 Video Detector and Downloader
// @version      1.4.8
// @description  自动检测页面m3u8视频并进行完整下载。检测到m3u8链接后会自动出现在页面右上角位置，点击下载即可跳转到m3u8下载器。
// @description:zh-TW  自動檢測頁面m3u8視頻並進行完整下載。檢測到m3u8鏈接後會自動出現在頁面右上角位置，點擊下載即可跳轉到m3u8下載器。
// @description:en  Automatically detect the m3u8 video of the page and download it completely. Once detected the m3u8 link, it will appear in the upper right corner of the page. Click download to jump to the m3u8 downloader.
// @icon         https://mvideo.whywhathow.fun/favicon.png
// @updateURL    https://raw.githubusercontent.com/WhyWhatHow/powertoys4browser/master/js/m3u8-detector-downloader.user.js
// @downloadURL  https://raw.githubusercontent.com/WhyWhatHow/powertoys4browser/master/js/m3u8-detector-downloader.user.js
// @author       whywhathow
// @license      MIT
// @namespace    https://mvideo.whywhathow.fun/
// @homepage     https://mvideo.whywhathow.fun/
// @match        *://*/*
// @require      https://mvideo.whywhathow.fun/vendor/m3u8-parser.min.js#sha256-EHt9nh70BIO94UrE56NBlBUPd4ca0a0BJ1ClXzvPwwg=
// @connect      *
// @grant        unsafeWindow
// @grant        GM_openInTab
// @grant        GM.openInTab
// @grant        GM_getValue
// @grant        GM.getValue
// @grant        GM_setValue
// @grant        GM.setValue
// @grant        GM_deleteValue
// @grant        GM.deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @run-at       document-start
//
// ==/UserScript==

// 共用工具: 下方两个功能块 (m3u8 嗅探 / 磁力按钮) 都会用到
function addStyle(s) {
  const style = document.createElement("style");
  style.innerHTML = s;
  document.documentElement.appendChild(style);
}

(function () {
  "use strict";

  // ============================================================
  // 部署配置 (改这里 + 上方 @require 即可切换环境)
  //   生产:       "mvideo.whywhathow.fun" (Cloudflare Pages)
  //   本地开发:   "localhost:3443"  (先 node m3u8-downloader/server.js)
  // ============================================================
  const DOWNLOADER_HOST = "mvideo.whywhathow.fun";

  // 真实 Referer 头不含 #fragment 与 userinfo, 这里统一清洗
  function cleanReferer(href) {
    try {
      const u = new URL(href);
      u.hash = "";
      u.username = "";
      u.password = "";
      return u.href;
    } catch (e) {
      return href;
    }
  }

  const mgmapi = {
    async getValue(name, defaultVal) {
      return await (
        typeof GM_getValue === "function" ? GM_getValue : GM.getValue
      )(name, defaultVal);
    },
    async setValue(name, value) {
      return await (
        typeof GM_setValue === "function" ? GM_setValue : GM.setValue
      )(name, value);
    },
    async deleteValue(name) {
      return await (
        typeof GM_deleteValue === "function" ? GM_deleteValue : GM.deleteValue
      )(name);
    },
    openInTab(url, open_in_background = false) {
      return (typeof GM_openInTab === "function" ? GM_openInTab : GM.openInTab)(
        url,
        open_in_background,
      );
    },
    xmlHttpRequest(details) {
      return (
        typeof GM_xmlhttpRequest === "function"
          ? GM_xmlhttpRequest
          : GM.xmlHttpRequest
      )(details);
    },
    copyText(text) {
      copyTextToClipboard(text);
      function copyTextToClipboard(text) {
        // 复制文本
        var copyFrom = document.createElement("textarea");
        copyFrom.textContent = text;
        document.body.appendChild(copyFrom);
        copyFrom.select();
        document.execCommand("copy");
        copyFrom.blur();
        document.body.removeChild(copyFrom);
      }
    },
    message(text, disappearTime = 5000) {
      const id = "f8243rd238-gm-message-panel";
      let p = document.querySelector(`#${id}`);
      if (!p) {
        p = document.createElement("div");
        p.id = id;
        p.style = `
                    position: fixed;
                    bottom: 20px;
                    right: 20px;
                    display: flex;
                    flex-direction: column;
                    align-items: end;
                    z-index: 999999999999999;
                `;
        (document.body || document.documentElement).appendChild(p);
      }
      let mdiv = document.createElement("div");
      mdiv.innerText = text;
      mdiv.style = `
                padding: 3px 8px;
                border-radius: 5px;
                background: black;
                box-shadow: #000 1px 2px 5px;
                margin-top: 10px;
                font-size: small;
                color: #fff;
                text-align: right;
            `;
      p.appendChild(mdiv);
      setTimeout(() => {
        p.removeChild(mdiv);
      }, disappearTime);
    },
  };

  if (
    location.host === "tools.whywhwathow.fun" ||
    location.host === "localhost:3000" ||
    location.host === DOWNLOADER_HOST
  ) {
    unsafeWindow.__m3u8_userscript = true;
    addStyle("#userscript-tip{display:none !important;}");

    // 特权请求通道: 页面所有请求 (m3u8 / 分片 / key) 统一走这里
    // - GM_xmlhttpRequest 绕过 CORS
    // - 自动带上源页面的 referer/origin (绕过防盗链)
    //   referer 来源优先级: 页面显式设置的 __m3u8Referer (下载器页 Referer 输入框) > URL hash 的 referer 参数
    //   页面 headers 里已显式给出 referer/origin 时不再覆盖, 允许用户自定义
    unsafeWindow.__m3u8Fetch = async function (url, opts = {}) {
      const headers = { ...(opts.headers || {}) };
      const has = (name) => Object.keys(headers).some((k) => k.toLowerCase() === name);
      let ref = unsafeWindow.__m3u8Referer || "";
      if (!ref) {
        try { ref = new URLSearchParams(location.hash.slice(1)).get("referer") || ""; } catch (e) {}
      }
      if (ref && !has("referer")) {
        try {
          headers.referer = cleanReferer(ref);
          if (!has("origin")) headers.origin = new URL(ref).origin;
        } catch (e) {}
      }
      // 首次请求打印一次实际 headers, 便于在页面控制台确认 Referer/Cookie 是否真正发出
      if (!unsafeWindow.__m3u8FetchLogged) {
        unsafeWindow.__m3u8FetchLogged = true;
        console.log("[m3u8-bridge] 首次请求:", url, "| headers:", headers);
      }
      return await new Promise((resolve, reject) => {
        mgmapi.xmlHttpRequest({
          method: (opts.method || "GET").toUpperCase(),
          url,
          responseType: "arraybuffer",
          headers,
          timeout: opts.timeout || 30000,
          onload(r) {
            const ok = r.status >= 200 && r.status < 300;
            if (!ok) return reject(new Error(`HTTP ${r.status}`));
            resolve({
              ok: true,
              status: r.status,
              statusText: r.statusText || "",
              async arrayBuffer() { return r.response; },
              async text() { return new TextDecoder().decode(r.response); },
            });
          },
          onerror() { reject(new Error("网络错误 (GM_xmlhttpRequest)")); },
          ontimeout() { reject(new Error("请求超时")); },
        });
      });
    };

    return;
  }

  // iframe 信息交流
  // 目前只用于获取顶部标题
  window.addEventListener("message", async (e) => {
    if (e.data === "3j4t9uj349-gm-get-title") {
      let name = `top-title-${Date.now()}`;
      await mgmapi.setValue(name, document.title);
      e.source.postMessage(`3j4t9uj349-gm-top-title-name:${name}`, "*");
    }
  });

  function getTopTitle() {
    return new Promise((resolve) => {
      window.addEventListener("message", async function l(e) {
        if (typeof e.data === "string") {
          if (e.data.startsWith("3j4t9uj349-gm-top-title-name:")) {
            let name = e.data.slice("3j4t9uj349-gm-top-title-name:".length);
            await new Promise((r) => setTimeout(r, 5)); // 等5毫秒 确定 setValue 已经写入
            resolve(await mgmapi.getValue(name));
            mgmapi.deleteValue(name);
            window.removeEventListener("message", l);
          }
        }
      });
      window.top.postMessage("3j4t9uj349-gm-get-title", "*");
    });
  }

  {
    // 请求检测
    const _r_text = unsafeWindow.Response.prototype.text;
    unsafeWindow.Response.prototype.text = function () {
      return new Promise((resolve, reject) => {
        _r_text
          .call(this)
          .then((text) => {
            resolve(text);
            if (checkContent(text)) doM3U({ url: this.url, content: text });
          })
          .catch(reject);
      });
    };

    const _open = unsafeWindow.XMLHttpRequest.prototype.open;
    unsafeWindow.XMLHttpRequest.prototype.open = function (...args) {
      this.addEventListener("load", () => {
        try {
          let content = this.responseText;
          if (checkContent(content)) doM3U({ url: args[1], content });
        } catch {}
      });
      return _open.apply(this, args);
    };

    function checkContent(content) {
      if (content.trim().startsWith("#EXTM3U")) {
        return true;
      }
    }

    // 检查纯视频
    setInterval(doVideos, 1000);
  }

  const rootDiv = document.createElement("div");
  rootDiv.style = `
        position: fixed;
        z-index: 9999999999999999;
        opacity: 0.9;
    `;
  rootDiv.style.display = "none";
  document.documentElement.appendChild(rootDiv);

  const shadowDOM = rootDiv.attachShadow({ mode: "open" });
  const wrapper = document.createElement("div");
  shadowDOM.appendChild(wrapper);

  // 指示器
  const bar = document.createElement("div");
  bar.style = `
        text-align: right;
    `;
  bar.innerHTML = `
        <span
            class="number-indicator"
            data-number="0"
            style="
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 25px;
                height: 25px;
                background: #fff;
                padding: 10px;
                border-radius: 100px;
                margin-bottom: 5px;
                cursor: pointer;
                border: 3px solid #83838382;
                overflow: hidden;
                font-size: 24px;
                line-height: 1;
                font-family: 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif;
                user-select: none;
            "
        >🎬</span>
    `;

  wrapper.appendChild(bar);

  // 样式
  const style = document.createElement("style");

  style.innerHTML = `
        .number-indicator{
            position:relative;
        }

        .number-indicator::after{
            content: attr(data-number);
            position: absolute;
            bottom: 0;
            right: 0;
            color: #40a9ff;
            font-size: 14px;
            font-weight: bold;
            background: #000;
            border-radius: 10px;
            padding: 3px 5px;
        }

        .copy-link:active{
            color: #ccc;
        }

        .download-btn:hover{
            text-decoration: underline;
        }
        .download-btn:active{
            opacity: 0.9;
        }

        .m3u8-item{
            color: white;
            margin-bottom: 5px;
            display: flex;
            flex-direction: row;
            background: black;
            padding: 3px 10px;
            border-radius: 3px;
            font-size: 14px;
            user-select: none;
        }

        [data-shown="false"] {
            opacity: 0.8;
            zoom: 0.8;
        }

        [data-shown="false"]:hover{
            opacity: 1;
        }

        [data-shown="false"] .m3u8-item{
            display: none;
        }

    `;

  wrapper.appendChild(style);

  const barBtn = bar.querySelector(".number-indicator");

  // 关于显隐和移动

  (async function () {
    let shown = await GM_getValue("shown", true);
    wrapper.setAttribute("data-shown", shown);

    let x = await GM_getValue("x", 10);
    let y = await GM_getValue("y", 10);

    x = Math.min(innerWidth - 50, x);
    y = Math.min(innerHeight - 50, y);

    if (x < 0) x = 0;
    if (y < 0) y = 0;

    rootDiv.style.top = `${y}px`;
    rootDiv.style.right = `${x}px`;

    barBtn.addEventListener("mousedown", (e) => {
      let startX = e.pageX;
      let startY = e.pageY;

      let moved = false;

      let mousemove = (e) => {
        let offsetX = e.pageX - startX;
        let offsetY = e.pageY - startY;
        if (moved || Math.abs(offsetX) + Math.abs(offsetY) > 5) {
          moved = true;
          rootDiv.style.top = `${y + offsetY}px`;
          rootDiv.style.right = `${x - offsetX}px`;
        }
      };
      let mouseup = (e) => {
        let offsetX = e.pageX - startX;
        let offsetY = e.pageY - startY;

        if (moved) {
          x -= offsetX;
          y += offsetY;
          mgmapi.setValue("x", x);
          mgmapi.setValue("y", y);
        } else {
          shown = !shown;
          mgmapi.setValue("shown", shown);
          wrapper.setAttribute("data-shown", shown);
        }

        removeEventListener("mousemove", mousemove);
        removeEventListener("mouseup", mouseup);
      };
      addEventListener("mousemove", mousemove);
      addEventListener("mouseup", mouseup);
    });
  })();

  let count = 0;
  let shownUrls = [];

  function doVideos() {
    for (let v of Array.from(document.querySelectorAll("video"))) {
      if (
        v.duration &&
        v.src &&
        v.src.startsWith("http") &&
        !shownUrls.includes(v.src)
      ) {
        const src = v.src;
        showVideo({
          type: "video",
          url: new URL(src),
          duration: `${Math.ceil((v.duration * 10) / 60) / 10} mins`,
          download() {
            mgmapi.openInTab(src);
          },
        });
      }
    }
  }

  function tryParseM3u8(content) {
    try {
      if (typeof m3u8Parser !== 'undefined' && typeof m3u8Parser.Parser === 'function') {
        const parser = new m3u8Parser.Parser();
        parser.push(content);
        parser.end();
        return parser.manifest;
      }
    } catch {}
    return null;
  }

  async function doM3U({ url, content }) {
    url = new URL(url);

    if (shownUrls.includes(url.href)) return;

    // 在"检测到 m3u8 的这一刻"记录来源页地址: 即浏览器给该请求实际发送 Referer 的文档地址
    // (若视频在 iframe 中播放, 这里就是 iframe 的地址, 与播放器请求时携带的 Referer 一致)
    const sourceRef = cleanReferer(location.href);

    // 解析 m3u (解析失败不阻塞, 跳转后下载器页面会重新解析)
    content = content || (await (await fetch(url)).text());
    const manifest = tryParseM3u8(content);

    if (manifest && manifest.segments) {
      let duration = 0;
      manifest.segments.forEach((segment) => {
        duration += segment.duration;
      });
      manifest.duration = duration;
    }

    showVideo({
      type: "m3u8",
      url,
      duration: manifest && manifest.duration
        ? `${Math.ceil((manifest.duration * 10) / 60) / 10} mins`
        : manifest && manifest.playlists
          ? `多(Multi)(${manifest.playlists.length})`
          : "未知(unknown)",
      async download() {
        mgmapi.openInTab(
          `https://${DOWNLOADER_HOST}/#${new URLSearchParams({
            m3u8: url.href,
            referer: sourceRef,
            filename: (await getTopTitle()) || "",
          })}`,
        );
      },
    });
  }

  async function showVideo({ type, url, duration, download }) {
    let div = document.createElement("div");
    div.className = "m3u8-item";
    div.innerHTML = `
            <span>${type}</span>
            <span
                class="copy-link"
                title="${url}"
                style="
                    max-width: 200px;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    overflow: hidden;
                    margin-left: 10px;
                "
            >${url.pathname}</span>
            <span
                style="
                    margin-left: 10px;
                    flex-grow: 1;
                "
            >${duration}</span>
            <span
                class="download-btn"
                style="
                    margin-left: 10px;
                    cursor: pointer;
            ">下载(Download)</span>
        `;

    div.querySelector(".copy-link").addEventListener("click", () => {
      // 复制链接
      mgmapi.copyText(url.href);
      mgmapi.message("已复制链接 (link copied)", 2000);
    });

    div.querySelector(".download-btn").addEventListener("click", download);

    rootDiv.style.display = "block";

    count++;

    shownUrls.push(url.href);

    barBtn.setAttribute("data-number", count);

    wrapper.appendChild(div);
  }
})();

(function () {
  "use strict";

  const reg = /magnet:\?xt=urn:btih:\w{10,}([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/;

  let l = navigator.language || "en";
  if (l.startsWith("en-")) l = "en";
  else if (l.startsWith("zh-")) l = "zh-CN";
  else l = "en";

  const T = {
    en: {
      play: "Play",
    },
    "zh-CN": {
      play: "播放",
    },
  }[l];

  whenDOMReady(() => {
    addStyle(`
            button[data-wtmzjk-mag-url]{
                all: initial;
                border: none;
                outline: none;
                background: #08a6f7;
                margin: 2px 8px;
                color: white;
                cursor: pointer;
                display: inline-flex;
                height: 1.6em;
                padding: 0 .8em;
                align-items: center;
                justify-content: center;
                transition: background .15s;
                text-decoration: none;
                border-radius: 0.8em;
                font-size: small;
            }
            button[data-wtmzjk-mag-url]>svg{
                height: 60%;
                fill: white;
                pointer-events: none;
            }
            button[data-wtmzjk-mag-url]:hover{
                background: #39b9f9;
            }
            button[data-wtmzjk-mag-url]:active{
                background: #0797df;
            }
            button[data-wtmzjk-mag-url]>span{
                pointer-events: none;
                font-size: small;margin-right: .5em;font-weight:bold;color:white !important;
            }
        `);
    window.addEventListener("click", onEvents, true);
    window.addEventListener("mousedown", onEvents, true);
    window.addEventListener("mouseup", onEvents, true);

    watchBodyChange(work);
  });

  function onEvents(e) {
    if (e.target.hasAttribute("data-wtmzjk-mag-url")) {
      e.preventDefault();
      e.stopPropagation();
      if (e.type == "click") {
        let a = document.createElement("a");
        a.href =
          "https://www.diancigaoshou.com/#" +
          new URLSearchParams({
            url: e.target.getAttribute("data-wtmzjk-mag-url"),
          });
        a.target = "_blank";
        a.click();
      }
    }
  }

  function createWatchButton(url, isForPlain = false) {
    let button = document.createElement("button");
    button.setAttribute("data-wtmzjk-mag-url", url);
    if (isForPlain) button.setAttribute("data-wtmzjk-button-for-plain", "");
    button.innerHTML = `<span>${T.play}</span><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512"><!--! Font Awesome Pro 6.2.0 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license (Commercial License) Copyright 2022 Fonticons, Inc. --><path d="M73 39c-14.8-9.1-33.4-9.4-48.5-.9S0 62.6 0 80V432c0 17.4 9.4 33.4 24.5 41.9s33.7 8.1 48.5-.9L361 297c14.3-8.7 23-24.2 23-41s-8.7-32.2-23-41L73 39z"/></svg>`;
    return button;
  }

  function hasPlainMagUrlThatNotHandled() {
    let m = document.body.textContent.match(new RegExp(reg, "g"));
    return (
      document.querySelectorAll(`[data-wtmzjk-button-for-plain]`).length !=
      (m ? m.length : 0)
    );
  }

  function work() {
    if (!document.body) return;
    if (hasPlainMagUrlThatNotHandled()) {
      for (let node of getAllTextNodes(document.body)) {
        if (
          node.nextSibling &&
          node.nextSibling.hasAttribute &&
          node.nextSibling.hasAttribute("data-wtmzjk-mag-url")
        )
          continue;
        let text = node.nodeValue;
        if (!reg.test(text)) continue;
        let match = text.match(reg);
        if (match) {
          let url = match[0];
          let p = node.parentNode;
          p.insertBefore(
            document.createTextNode(text.slice(0, match.index + url.length)),
            node,
          );
          p.insertBefore(createWatchButton(url, true), node);
          p.insertBefore(
            document.createTextNode(text.slice(match.index + url.length)),
            node,
          );
          p.removeChild(node);
        }
      }
    }
    for (let a of Array.from(
      document.querySelectorAll(
        [
          "href",
          "value",
          "data-clipboard-text",
          "data-value",
          "title",
          "alt",
          "data-url",
          "data-magnet",
          "data-copy",
        ]
          .map((n) => `[${n}*="magnet:?xt=urn:btih:"]`)
          .join(","),
      ),
    )) {
      if (
        a.nextSibling &&
        a.nextSibling.hasAttribute &&
        a.nextSibling.hasAttribute("data-wtmzjk-mag-url")
      )
        continue; // 已经添加
      if (reg.test(a.textContent)) continue;
      for (let attr of a.getAttributeNames()) {
        let val = a.getAttribute(attr);
        if (!reg.test(val)) continue;
        let url = val.match(reg)[0];
        a.parentNode.insertBefore(createWatchButton(url), a.nextSibling);
      }
    }
  }

  function watchBodyChange(onchange) {
    let timeout;
    let observer = new MutationObserver(() => {
      if (!timeout) {
        timeout = setTimeout(() => {
          timeout = null;
          onchange();
        }, 200);
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
  }

  function getAllTextNodes(parent) {
    var re = [];
    if (
      [
        "STYLE",
        "SCRIPT",
        "BASE",
        "COMMAND",
        "LINK",
        "META",
        "TITLE",
        "XTRANS-TXT",
        "XTRANS-TXT-GROUP",
        "XTRANS-POPUP",
      ].includes(parent.tagName)
    )
      return re;
    for (let node of parent.childNodes) {
      if (node.childNodes.length) re = re.concat(getAllTextNodes(node));
      else if (
        Text.prototype.isPrototypeOf(node) &&
        !node.nodeValue.match(/^\s*$/)
      )
        re.push(node);
    }
    return re;
  }

  function whenDOMReady(f) {
    if (document.body) f();
    else window.addEventListener("DOMContentLoaded", f);
  }
})();
