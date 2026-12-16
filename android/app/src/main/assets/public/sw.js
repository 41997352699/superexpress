/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-7e5eb42b'], (function (workbox) { 'use strict';

  importScripts("/sw-push.js");
  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "sw-push.js",
    "revision": "a31c8aa4a140142763e177b0c04064ee"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "9d069bd490c803df26afe965808814f2"
  }, {
    "url": "pwa-512x512.png",
    "revision": "42ad8124d824a70ed3adc9bd06d38554"
  }, {
    "url": "pwa-192x192.png",
    "revision": "eed5f2e85984f073a6a38c093677b2e3"
  }, {
    "url": "index.html",
    "revision": "074edca91ac28d02414270d66ceab44c"
  }, {
    "url": "icon.svg",
    "revision": "1545701a5d4db64d45c047e14663b5bd"
  }, {
    "url": "icon-maskable.svg",
    "revision": "9e670c60fc2682e39c800f8eeecea1ee"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "351ed6b1a08478c32542bb3b9575bfb5"
  }, {
    "url": "src/assets/images/login_courier_hero_1795698353450.jpg",
    "revision": "9f69de20450dc5ffeeb057d01b9e7cd9"
  }, {
    "url": "src/assets/images/brand_express_logo_1795625096035.jpg",
    "revision": "a712bca614700f14b84c78d5b2c94cff"
  }, {
    "url": "assets/workbox-window.prod.es5-Bd17z0YL.js",
    "revision": null
  }, {
    "url": "assets/web-D9noKCUq.js",
    "revision": null
  }, {
    "url": "assets/web-C8oznZlW.js",
    "revision": null
  }, {
    "url": "assets/vendor-xlsx-3Ufj1Bpx.js",
    "revision": null
  }, {
    "url": "assets/vendor-react-C-fS-CN6.js",
    "revision": null
  }, {
    "url": "assets/vendor-leaflet-vh-t_kPv.css",
    "revision": null
  }, {
    "url": "assets/vendor-leaflet-DIpR-fd6.js",
    "revision": null
  }, {
    "url": "assets/vendor-icons-C7duBC1N.js",
    "revision": null
  }, {
    "url": "assets/rolldown-runtime-XKyaHtl9.js",
    "revision": null
  }, {
    "url": "assets/preload-helper-7y9sWmk5.js",
    "revision": null
  }, {
    "url": "assets/index-DH2C8zoS.css",
    "revision": null
  }, {
    "url": "assets/index-CwIOc6dg.js",
    "revision": null
  }, {
    "url": "assets/dist-CpWaZwbA.js",
    "revision": null
  }, {
    "url": "assets/brand_express_logo_1795625096035-C_bfP3qw.jpg",
    "revision": null
  }, {
    "url": "assets/api-DzHhIM8-.js",
    "revision": null
  }, {
    "url": "assets/PublicTrackView-BVXA0OHe.js",
    "revision": null
  }, {
    "url": "assets/PermissionsSetupModal-DIdP7I8v.js",
    "revision": null
  }, {
    "url": "assets/OsmMap-ChlSbHP8.js",
    "revision": null
  }, {
    "url": "assets/NoticesBanner-DJDP94RL.js",
    "revision": null
  }, {
    "url": "assets/DailyReportPanel-B5wu6Hp3.js",
    "revision": null
  }, {
    "url": "assets/CourierRankingPanel-f7RJCIQW.js",
    "revision": null
  }, {
    "url": "assets/CourierPayoutsPanel-CXSoDYwB.js",
    "revision": null
  }, {
    "url": "assets/CourierDashboard-BmGUqz5e.js",
    "revision": null
  }, {
    "url": "assets/ClientDashboard-iK3Q_rUh.js",
    "revision": null
  }, {
    "url": "assets/ChatPanel-Cs5pYBa-.js",
    "revision": null
  }, {
    "url": "assets/BackgroundAudioCenterModal-3pnGrYxJ.js",
    "revision": null
  }, {
    "url": "assets/AudioFilePicker-CRHlZ4ma.js",
    "revision": null
  }, {
    "url": "assets/AdminDashboard-CLBuUAXs.js",
    "revision": null
  }, {
    "url": "assets/AddressPicker-t9l4R7VM.js",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "351ed6b1a08478c32542bb3b9575bfb5"
  }, {
    "url": "icon-maskable.svg",
    "revision": "9e670c60fc2682e39c800f8eeecea1ee"
  }, {
    "url": "icon.svg",
    "revision": "1545701a5d4db64d45c047e14663b5bd"
  }, {
    "url": "pwa-192x192.png",
    "revision": "eed5f2e85984f073a6a38c093677b2e3"
  }, {
    "url": "pwa-512x512.png",
    "revision": "42ad8124d824a70ed3adc9bd06d38554"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "9d069bd490c803df26afe965808814f2"
  }, {
    "url": "sw-push.js",
    "revision": "a31c8aa4a140142763e177b0c04064ee"
  }, {
    "url": "manifest.webmanifest",
    "revision": "302df92c235cff7d2609fd6026a55bbf"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("/index.html"), {
    denylist: [/^\/api\//, /^\/ws\//]
  }));

}));
