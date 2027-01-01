import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseHome } from "../src/parsers/ylnimeParser.js";
import { pickBannerSearchHit, resolveBannerSlugs } from "../src/services/animeService.js";

function heroFixture(inner) {
  return `<!DOCTYPE html><html><body>
    <div class="carousel-inner">
      <div class="carousel-item active">${inner}</div>
    </div>
  </body></html>`;
}

describe("Banner hero: ekstraksi slug parser & resolusi slug service", () => {
  it("extracts banner slug from a /anime/<slug> path link", () => {
    const { banners } = parseHome(
      heroFixture(`
        <a href="https://ylnime.com/anime/demon-slayer-sub-indo">
          <img class="banner-img" src="https://s4.anilist.co/file/anilistcdn/media/anime/banner/990-x.jpg" alt="Demon Slayer" />
        </a>
        <h2>Demon Slayer</h2>
        <p>Pemburu iblis.</p>`)
    );
    assert.equal(banners.length, 1);
    assert.equal(banners[0].slug, "demon-slayer-sub-indo");
    assert.equal(banners[0].rawSlug, "demon-slayer-sub-indo");
  });

  it("extracts banner series slug from an episode token link", () => {
    const { banners } = parseHome(
      heroFixture(`
        <a href="index.php?episode=al-777-12__my-hero-academia-sub-indo">
          <img class="banner-img" src="https://s4.anilist.co/file/anilistcdn/media/anime/banner/991-x.jpg" alt="My Hero Academia" />
        </a>
        <h2>My Hero Academia</h2>
        <p>Para pahlawan.</p>`)
    );
    assert.equal(banners.length, 1);
    assert.equal(banners[0].slug, "my-hero-academia-sub-indo");
  });

  it("extracts banner slug from a data-series attribute when there is no link", () => {
    const html = `<!DOCTYPE html><html><body>
      <div class="carousel-item" data-series="solo-leveling-sub-indo">
        <img class="banner-img" src="https://s4.anilist.co/file/anilistcdn/media/anime/banner/992-x.jpg" alt="Solo Leveling" />
        <h2>Solo Leveling</h2>
        <p>Sang pemburu terlemah.</p>
      </div>
    </body></html>`;
    const { banners } = parseHome(html);
    assert.equal(banners.length, 1);
    assert.equal(banners[0].slug, "solo-leveling-sub-indo");
  });

  it("resolves an empty live banner slug by matching its title against other home sections", () => {
    const liveBanners = [
      {
        title: "ONE PIECE",
        slug: "",
        rawSlug: "",
        banner: "https://s4.anilist.co/file/anilistcdn/media/anime/banner/21-wf37VakJmZqs.jpg",
        poster: "https://s4.anilist.co/file/anilistcdn/media/anime/banner/21-wf37VakJmZqs.jpg",
        synopsis: "Action • Adventure • Comedy",
        genres: [],
        status: "Sedang Tayang",
      },
    ];
    const pools = [
      {
        today: [
          { title: "One Piece", slug: "1piece-sub-indo", rawSlug: "1piece-sub-indo" },
        ],
      },
    ];
    const resolved = resolveBannerSlugs(liveBanners, pools);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].slug, "1piece-sub-indo");
    assert.equal(resolved[0].rawSlug, "1piece-sub-indo");
    // Seni banner live tetap dipertahankan.
    assert.match(resolved[0].banner, /21-wf37VakJmZqs\.jpg/);
  });

  it("drops banners that cannot be resolved instead of emitting dead buttons, and dedupes by slug", () => {
    const banners = [
      { title: "Judul Tidak Ada Di Katalog Zzz", slug: "", rawSlug: "", banner: "x.jpg", genres: [] },
      { title: "One Piece", slug: "", rawSlug: "", banner: "y.jpg", genres: [] },
      { title: "One Piece", slug: "", rawSlug: "", banner: "z.jpg", genres: [] },
    ];
    const pools = [[{ title: "One Piece", slug: "1piece-sub-indo", rawSlug: "1piece-sub-indo" }]];
    const resolved = resolveBannerSlugs(banners, pools);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].slug, "1piece-sub-indo");
  });

  it("keeps banners that already have a slug untouched", () => {
    const banners = [
      { title: "Bleach", slug: "bleach", rawSlug: "bleach", banner: "b.jpg", genres: ["Action"] },
    ];
    const resolved = resolveBannerSlugs(banners, []);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].slug, "bleach");
    assert.deepEqual(resolved[0].genres, ["Action"]);
  });
  it("picks an exact normalized-title hit from live search results", () => {
    const items = [
      { title: "Demons' Crest", slug: "demons-crest-sub-indo", rawSlug: "demons-crest-sub-indo" },
      { title: "Demon Slayer", slug: "demon-slayer-sub-indo", rawSlug: "demon-slayer-sub-indo" },
    ];
    const hit = pickBannerSearchHit("Demons' Crest", items);
    assert.equal(hit?.slug, "demons-crest-sub-indo");
  });

  it("rejects overly short subset matches from search results", () => {
    const items = [{ title: "Conan", slug: "conan", rawSlug: "conan" }];
    assert.equal(pickBannerSearchHit("Meitantei Conan", items), null);
    assert.equal(pickBannerSearchHit("Meitantei Conan", []), null);
  });

});
