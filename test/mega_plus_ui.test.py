"""Run with python test/mega_plus_ui.test.py [chromium|webkit] [base URL].

Each page has isolated storage. Only the local hotseat payment fixture seeds a
board. Online play uses a new room, unmodified client state and a real reload.
"""
import sys
from playwright.sync_api import expect, sync_playwright

BASE = (sys.argv[2] if len(sys.argv) > 2 else 'http://127.0.0.1:8765').rstrip('/') + '/'
ENGINE = sys.argv[1] if len(sys.argv) > 1 else 'chromium'


def check_deal(page, plus):
    expect(page.locator('#game')).to_be_visible()
    assert page.evaluate('PSGame.G.megaPlus') is plus
    assert page.evaluate('PSGame.G.megaOffer.length') == (15 if plus else 10)
    expect(page.locator('#field .tier-mega .card')).to_have_count(5 if plus else 10)
    expect(page.locator('#field .mega-tabs')).to_have_count(int(plus))
    for tier, prefix, count in [('legend', 'lg_', 2 if plus else 1), ('rare', 'rr_', 1)]:
        expect(page.locator(f'#field [data-card^="{prefix}"]')).to_have_count(count)
        expect(page.locator(f'#field [data-tier="{tier}"] .count')).to_have_text(str(5 - count))
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')


def inspect(page, selector, name, requirement):
    page.locator(selector).click()
    expect(page.locator('#inspect')).to_be_visible()
    expect(page.locator('#inspect-img')).to_have_attribute('alt', name)
    page.wait_for_function("document.querySelector('#inspect-img').naturalWidth > 0")
    expect(page.locator('#inspect .route-guide')).to_contain_text(requirement)
    assert page.evaluate("""() => {
        const img = document.querySelector('#inspect-img');
        const m = PSGame.MEGA_DB.find(m => m.name === img.alt);
        return !!m && img.naturalWidth === 560 && img.naturalHeight === 747 &&
            img.src.endsWith(m.img) && document.querySelector('#inspect .stone-info').textContent ===
            m.stoneName + ' · ' + m.stoneEn;
    }""")
    page.keyboard.press('Escape')
    expect(page.locator('#inspect')).to_be_hidden()


def local_setup(page):
    page.goto(BASE)
    enabled = page.locator('#opt-megas')
    plus = page.locator('#opt-mega-plus')
    expect(enabled).not_to_be_checked()
    expect(plus).to_be_hidden()
    enabled.check()
    expect(plus).not_to_be_checked()
    plus.check()
    expect(page.locator('#opt-pool [data-preview-mega]')).to_have_count(5)
    expect(page.locator('#start-btn')).to_be_in_viewport(ratio=1)
    page.wait_for_function("""[...document.querySelectorAll('#opt-pool .extra-preview img')]
        .every(img => img.complete && img.naturalWidth > 0)""")
    inspect(page, '[data-preview-mega="mg_14"]', '超级蒂安希', '传说卡「蒂安希」')
    enabled.uncheck()
    expect(plus).to_be_hidden()
    expect(plus).not_to_be_checked()
    enabled.check()
    expect(page.locator('#opt-pool .extra-preview')).to_be_hidden()
    page.locator('#start-btn').click()
    check_deal(page, False)
    page.once('dialog', lambda d: d.accept())
    page.locator('#menu-btn').click()
    enabled.check()
    plus.check()
    page.once('dialog', lambda d: d.accept())
    page.locator('#start-btn').click()
    check_deal(page, True)
    expect(page.locator('[data-mega-tab="owned"]')).to_be_disabled()
    page.locator('[data-mega-fold]').click()
    expect(page.locator('#field .tier-mega')).to_have_count(0)
    page.locator('[data-mega-tab="plus"]').click()
    expect(page.locator('#field .tier-mega .card')).to_have_count(5)
    for key, size in [('classic', 10), ('plus', 5)]:
        tab = page.locator(f'[data-mega-tab="{key}"]')
        tab.click()
        expect(tab).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('#field .tier-mega .card')).to_have_count(size)
        for m in page.evaluate("PSGame.MEGA_DB.filter(m => !!m.megaPlus === " + ('true' if key == 'plus' else 'false') + ")"):
            inspect(page, f'#field [data-card="{m["id"]}"]', m['name'], m['stoneName'])
    inspect(page, '#field [data-card="mg_12"]', '超级化石翼龙', '稀有卡「化石翼龙」')
    field = page.evaluate('PSGame.G.field')
    page.reload()
    page.locator('#resume-btn').click()
    check_deal(page, True)
    assert page.evaluate('PSGame.G.field') == field
    print('PASS setup, opt-out, classic deal, previews, tabs, special piles and resume', flush=True)


def jpeg_previews(page):
    page.goto(BASE + '?nowebp=1')
    page.locator('#opt-megas').check()
    page.locator('#opt-mega-plus').check()
    imgs = page.locator('#opt-preview img')
    expect(imgs).to_have_count(5)
    assert imgs.evaluate_all("""async items => {
        await Promise.all(items.map(img => img.decode()));
        return items.every(img => new URL(img.src).pathname.endsWith('.jpg') &&
            img.naturalWidth === 560 && img.naturalHeight === 747);
    }""")
    inspect(page, '[data-preview-mega="mg_15"]', '超级捷拉奥拉', '捷拉奥拉进化石')
    print('PASS JPEG fallback for five new cards and enlarged preview', flush=True)


def local_payment(page):
    # Stage two human players at a clean turn boundary. One yellow discount,
    # two yellow balls and one wildcard cover the four-yellow printed cost.
    page.evaluate("""() => {
        const { E, DB, MEGA_DB, enterGame } = PSGame;
        const g = E.createGame(DB, { numPlayers: 2, seed: 713, megas: true, megaPlus: true, megaDB: MEGA_DB });
        const p = g.players[0];
        for (const id of ['s3_13', 's1_02']) {
            const tier = g.byId[id].tier, f = g.field[tier], d = g.decks[tier];
            if (f.includes(id)) f[f.indexOf(id)] = d.pop();
            else if (d.includes(id)) d.splice(d.indexOf(id), 1);
            else throw new Error('Missing fixture card ' + id);
            p.board.push(id);
        }
        p.tokens.yellow = 2; g.supply.yellow -= 2;
        p.tokens.purple = 1; g.supply.purple -= 1;
        enterGame(g, { humans: 2 });
    }""")
    page.locator('#ready-btn').click()
    page.locator('[data-mega-tab="owned"]').click()
    expect(page.locator('#field .tier-mega .card')).to_have_count(1)
    inspect(page, '#field [data-card="mg_11"]', '超级快龙', '拿取 1 枚 Mega 代币')
    page.locator('#supply [data-take-mega]').click()
    evolve = page.locator('#action-bar [data-mega="mg_11"][data-mega-from="s3_13"]')
    expect(evolve).to_contain_text('2先机球+1大师球')
    evolve.click()
    expect(page.locator('#ready-btn')).to_be_visible()
    page.reload()
    page.locator('#resume-btn').click()
    page.locator('#ready-btn').click()
    assert page.evaluate("""() => {
        const { E, G: g } = PSGame, p = g.players[0];
        return g.turn === 1 && g.megaPlus && g.megaOffer.length === 14 && !g.megaOffer.includes('mg_11')
            && p.board.includes('mg_11') && !p.board.includes('s3_13') && p.buried.includes('s3_13')
            && E.scoreOf(g, p) === 6 && E.bonusOf(g, p, 'black') === 2 && E.tokenTotal(p) === 0
            && p.megaToken === 0 && g.supply.megaToken === 4 && g.supply.yellow === 4 && g.supply.purple === 5;
    }""")
    expect(page.locator('#field .tier-mega .card')).to_have_count(4)
    print('PASS owned filter, discounted wildcard payment, Mega token return and saved evolution', flush=True)


def branch_visibility(page):
    page.evaluate("""() => {
        const { E, DB, MEGA_DB, enterGame } = PSGame;
        const g = E.createGame(DB, { numPlayers: 2, seed: 713, megas: true, megaPlus: true, megaDB: MEGA_DB });
        const p = g.players[0];
        for (const id of ['s3_11', 'lg_07']) {
            const tier = g.byId[id].tier, field = g.field[tier], deck = g.decks[tier];
            if (field.includes(id)) field[field.indexOf(id)] = deck.pop();
            else deck.splice(deck.indexOf(id), 1);
            p.board.push(id);
        }
        p.tokens.red = 4; g.supply.red -= 4;
        p.tokens.black = 4; g.supply.black -= 4;
        enterGame(g, { humans: 2 });
    }""")
    page.locator('#ready-btn').click()
    page.locator('[data-mega-tab="owned"]').click()
    expect(page.locator('#field .tier-mega .card')).to_have_count(4)
    page.locator('#supply [data-take-mega]').click()
    expect(page.locator('#action-bar [data-mega="mg_06"]')).to_be_visible()
    page.locator('#action-bar [data-mega="mg_04"]').click()
    page.locator('#ready-btn').click()
    page.locator('[data-mega-tab="classic"]').click()
    expect(page.locator('#field [data-card="mg_06"]')).to_have_count(0)
    expect(page.locator('#field [data-card="mg_08"], #field [data-card="mg_10"]')).to_have_count(2)
    print('PASS all 15 card details and exclusive X/Y presentation', flush=True)


def online(host, guest):
    host.goto(BASE)
    host.locator('#online-create').click()
    host.wait_for_function('Net.isOpen() && PSGame.UI.net.seat === 0')
    guest.goto(host.url)
    guest.wait_for_function('Net.isOpen() && PSGame.UI.net.seat === 1')
    expect(guest.locator('.lobby-exp')).to_be_hidden()
    expect(guest.locator('#lobby-mega-plus')).to_be_disabled()
    host.locator('#lobby-megas').check()
    host.locator('#lobby-mega-plus').check()
    expect(host.locator('#lobby-pool [data-preview-mega]')).to_have_count(5)
    inspect(host, '#lobby-pool [data-preview-mega="mg_11"]', '超级快龙', '快龙进化石')
    host.locator('#lobby-start').click()
    for page in (host, guest):
        check_deal(page, True)
    field = host.evaluate('PSGame.G.field')
    assert guest.evaluate('PSGame.G.field') == field
    guest.reload()
    guest.wait_for_function('Net.isOpen() && PSGame.UI.net.seat === 1 && PSGame.G')
    check_deal(guest, True)
    assert guest.evaluate('PSGame.G.field') == field
    assert guest.evaluate('PSGame.G.decks.legend.every(id => id === null)')
    for page in (guest, host):
        page.once('dialog', lambda d: d.accept())
        page.locator('#menu-btn').click()
        expect(page.locator('#setup')).to_be_visible()
    print('PASS host-only option, synchronized room and guest reload', flush=True)


with sync_playwright() as pw:
    browser = getattr(pw, ENGINE).launch()
    errors = []

    def new_page(mobile=True):
        viewport = {'width': 393, 'height': 717} if mobile else {'width': 1440, 'height': 900}
        page = browser.new_page(viewport=viewport, is_mobile=mobile, has_touch=mobile,
                                locale='zh-CN', service_workers='block')
        page.set_default_timeout(12000)
        page.on('pageerror', lambda e: errors.append(str(e)))
        return page

    try:
        local = new_page()
        local_setup(local)
        local_payment(local)
        branch_visibility(local)
        local.close()
        jpeg = new_page()
        jpeg_previews(jpeg)
        jpeg.close()
        online(new_page(mobile=False), new_page())
        assert not errors, errors
    finally:
        browser.close()
