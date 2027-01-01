import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  decodeObfuscatedStreamLink,
  normalizeEpisodeStreams,
  parseEpisodeHtml,
} from "../src/parsers/ylnimeParser.js";
import { ylnimeClient } from "../src/scrapers/ylnimeClient.js";

// Sampel nyata dari respons live `yl_ep_json=1` YLnime (terobfuscate `ylBuka`).
const LIVE_720P_S3 =
  "~NHBtLjM3NzQzNzQzNTA5NzEtOGEzMy9vci9kaS5lc3JldmVtaW5hLjNzLy86c3B0dGg=";
const LIVE_720P_PIXEL =
  "~ZGFvbG53b2Q/UnhKRmdEeFcvZWxpZi9pcGEvbW9jLm5pYXJkbGV4aXAvLzpzcHR0aA==";
const LIVE_1080P_S3 =
  "~NHBtLjkxMjg1NzQzNTA5NzEtMjc0OS9vci9kaS5lc3JldmVtaW5hLjNzLy86c3B0dGg=";
const LIVE_SLIME_S3 =
  "~NHBtLjM5MjBiNzAzYTllMTExMzctMjE5NDUxLWVkb3NpcGUvOTAvNjIwMi9vZWRpdi9kaS5lc3JldmVtaW5hLjNzLy86c3B0dGg=";

describe("decodeObfuscatedStreamLink: dekode link ylBuka YLnime", () => {
  it("mendekode link S3 720p live menjadi URL mp4 asli", () => {
    assert.equal(
      decodeObfuscatedStreamLink(LIVE_720P_S3),
      "https://s3.animeverse.id/ro/33a8-1790534734773.mp4"
    );
  });

  it("mendekode link Pixeldrain live (parameter ?download)", () => {
    assert.equal(
      decodeObfuscatedStreamLink(LIVE_720P_PIXEL),
      "https://pixeldrain.com/api/file/WxDgFJxR?download"
    );
  });

  it("mendekode link 1080p dan episode lain dengan algoritma yang sama", () => {
    assert.equal(
      decodeObfuscatedStreamLink(LIVE_1080P_S3),
      "https://s3.animeverse.id/ro/9472-1790534758219.mp4"
    );
    assert.match(decodeObfuscatedStreamLink(LIVE_SLIME_S3), /^https:\/\/s3\.animeverse\.id\//);
  });

  it("meneruskan URL polos apa adanya dan menolak sampah", () => {
    assert.equal(
      decodeObfuscatedStreamLink("https://s3.animeverse.id/ro/abc.mp4"),
      "https://s3.animeverse.id/ro/abc.mp4"
    );
    assert.equal(decodeObfuscatedStreamLink(""), "");
    assert.equal(decodeObfuscatedStreamLink("bukan-url"), "");
    assert.equal(decodeObfuscatedStreamLink("~tidakvalid!!!"), "");
  });
});

describe("normalizeEpisodeStreams: stream live ter-obfuscate menjadi playable", () => {
  it("menghasilkan stream mp4 yang bisa diputar dari respons yl_ep_json live", () => {
    const normalized = normalizeEpisodeStreams({
      episodeId: "al-150441-1180",
      seriesSlug: "1piece-sub-indo",
      title: "One Piece — Episode 1180",
      animeTitle: "One Piece",
      jsonResponses: [
        {
          ok: true,
          reso_dipakai: "720p",
          streams: [
            { reso: "720p", link: LIVE_720P_S3, provide: 871, id: 781722 },
            { reso: "720p", link: LIVE_720P_PIXEL, provide: 99, id: 781717 },
          ],
        },
      ],
      inlineStreams: [],
    });

    assert.equal(normalized.streams.length, 2);
    const s3 = normalized.streams.find((s) => s.provider === "Animeverse S3");
    assert.ok(s3, "stream Animeverse S3 harus ada");
    assert.equal(s3.type, "mp4");
    assert.equal(s3.playableDirect, true);
    assert.equal(s3.url, "https://s3.animeverse.id/ro/33a8-1790534734773.mp4");
    assert.ok(s3.proxyUrl.includes(encodeURIComponent(s3.url)));

    const pixel = normalized.streams.find((s) => s.provider === "Pixeldrain Cloud");
    assert.ok(pixel, "stream Pixeldrain harus ada");
    assert.equal(pixel.url, "https://pixeldrain.com/api/file/WxDgFJxR?download");
    assert.equal(normalized.defaultStreamUrl, "https://s3.animeverse.id/ro/33a8-1790534734773.mp4");
  });
});

describe("parseEpisodeHtml: inline `streams = ylBuka([...])`", () => {
  it("mengekstrak array stream dari wrapper ylBuka", () => {
    const html = `<!DOCTYPE html><html><body>
      <h1 id="ylJudulEp">One Piece Episode 1180</h1>
      <ol class="breadcrumb"><li><a href="index.php?series=1piece-sub-indo">One Piece</a></li></ol>
      <script>
        const streams = ylBuka([{"reso":"720p","link":"${LIVE_720P_S3}","provide":871,"id":781722},{"reso":"720p","link":"${LIVE_720P_PIXEL}","provide":99,"id":781717}]);
      </script>
    </body></html>`;

    const parsed = parseEpisodeHtml(html, "1piece-sub-indo", "al-150441-1180");
    assert.equal(parsed.inlineStreams.length, 2);
    assert.equal(parsed.inlineStreams[0].link, LIVE_720P_S3);
  });
});

describe("ylnimeClient.scrapeEpisode: integrasi dekode end-to-end (fetch stub)", () => {
  const realFetch = globalThis.fetch;
  const epHtml = `<!DOCTYPE html><html><body>
    <h1 id="ylJudulEp">One Piece Episode 1180</h1>
    <script>const streams = ylBuka([{"reso":"720p","link":"${LIVE_720P_S3}","provide":871,"id":781722}]);</script>
  </body></html>`;
  const jsonByReso = {
    "720p": {
      ok: true,
      episode: "al-150441-1180",
      reso_dipakai: "720p",
      reso_ada: ["720p"],
      streams: [
        { reso: "720p", link: LIVE_720P_S3, provide: 871, id: 781722 },
        { reso: "720p", link: LIVE_720P_PIXEL, provide: 99, id: 781717 },
      ],
    },
    "1080p": {
      ok: true,
      episode: "al-150441-1180",
      reso_dipakai: "1080p",
      reso_ada: ["1080p"],
      streams: [{ reso: "1080p", link: LIVE_1080P_S3, provide: 871, id: 781723 }],
    },
    "480p": { ok: false, streams: [] },
    "360p": { ok: false, streams: [] },
  };

  before(() => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("yl_ep_json=1")) {
        const reso = new URL(u).searchParams.get("reso") || "720p";
        return new Response(JSON.stringify(jsonByReso[reso] || { ok: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (u.includes("episode=")) {
        return new Response(epHtml, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      // Warmup sesi YLnime (GET /)
      return new Response("<html>ok</html>", {
        status: 200,
        headers: { "content-type": "text/html", "set-cookie": "PHPSESSID=testsession; path=/" },
      });
    };
    ylnimeClient.cooldownUntil = 0;
    ylnimeClient.consecutiveTimeouts = 0;
    ylnimeClient.cookies = new Map();
    ylnimeClient.sessionWarmedAt = 0;
  });

  after(() => {
    globalThis.fetch = realFetch;
  });

  it("mengembalikan stream mp4 terdekode untuk 720p dan 1080p", async () => {
    const ep = await ylnimeClient.scrapeEpisode({
      seriesSlug: "1piece-sub-indo",
      episodeId: "al-150441-1180",
      epNumber: null,
    });
    assert.ok(ep.streams.length >= 2);
    const urls = ep.streams.map((s) => s.url);
    assert.ok(urls.includes("https://s3.animeverse.id/ro/33a8-1790534734773.mp4"));
    assert.ok(urls.includes("https://s3.animeverse.id/ro/9472-1790534758219.mp4"));
    for (const s of ep.streams) {
      assert.ok(!s.url.startsWith("~"), "tidak ada link ter-obfuscate yang lolos");
      assert.ok(/^https:\/\//.test(s.url));
    }
  });
});
