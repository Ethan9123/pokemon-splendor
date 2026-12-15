"""Exercise home, local resume and room entry with Playwright.

Run against Wrangler local. No external room is joined, and every case uses
isolated browser storage. Pass the browser name as the optional first argument.
"""
import sys
from playwright.sync_api import expect, sync_playwright

BASE = 'http://127.0.0.1:8765/'
ENGINE = sys.argv[1] if len(sys.argv) > 1 else 'chromium'


def home_and_game(page):
    page.goto(BASE)
    page.set_default_timeout(7500)
    for width, height in [(320, 568), (360, 640), (393, 717), (430, 932), (768, 1024), (1440, 900)]:
        page.set_viewport_size({'width': width, 'height': height})
        assert page.evaluate('''() => document.documentElement.scrollWidth <= innerWidth &&
          ['#online-create','#online-join','#start-btn'].every(id => {
            const el = document.querySelector(id), r = el.getBoundingClientRect();
            return r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
          })'''), ('home', width, height)
    page.set_viewport_size({'width': 393, 'height': 717})
    page.locator('#rules-btn').click()
    expect(page.locator('#rules-title')).to_be_focused()
    page.keyboard.press('Escape')
    expect(page.locator('#rules-btn')).to_be_focused()
    page.locator('[data-name="0"]').fill('A<&>')
    page.locator('[data-diff="1"]').select_option('hard')
    page.locator('[data-n="4"]').click()
    page.locator('[data-name="3"]').fill('第四位')
    page.locator('[data-kind="3"]').select_option('ai')
    for n in (2, 4, 4):
        page.locator(f'[data-n="{n}"]').click()
    expect(page.locator('[data-name="3"]')).to_have_value('第四位')
    expect(page.locator('[data-kind="3"]')).to_have_value('ai')
    page.locator('[data-n="2"]').click()
    expect(page.locator('[data-diff="1"]')).to_have_value('hard')
    expect(page.locator('[data-name="0"]')).to_have_value('A<&>')
    page.locator('#opt-megas').click()
    expect(page.locator('#setup-goal')).to_contain_text('20 分')
    page.locator('#opt-megas').click()
    page.locator('#start-btn').click()
    expect(page.locator('#turn-banner')).to_contain_text('A<&>')
    for width, height in [(320, 568), (360, 640), (393, 717), (852, 393), (1024, 768), (1220, 800), (1440, 900)]:
        page.set_viewport_size({'width': width, 'height': height})
        page.evaluate('window.scrollTo(0,0)')
        page.wait_for_timeout(100)
        assert page.evaluate('''() => {
          if (document.documentElement.scrollWidth > innerWidth) return false;
          const rows = [...document.querySelectorAll('#field > .tier-row')];
          const dock = document.querySelector('#controls').getBoundingClientRect();
          return rows.length === 4 && rows.every(r => r.scrollWidth <= r.clientWidth + 1) &&
            (innerWidth >= 1000 || innerWidth > innerHeight ||
             rows[3].getBoundingClientRect().bottom <= dock.top + 1);
        }'''), ('board', width, height)
    page.set_viewport_size({'width': 393, 'height': 717})
    page.locator('.score-pill').last.click()
    expect(page.locator('#back-to-board')).to_be_visible()
    page.locator('#back-to-board').click()
    page.wait_for_function('scrollY === 0')
    for color in ['red', 'blue', 'black']:
        page.locator(f'.supply-row[data-color="{color}"]').click()
    expect(page.locator('[data-act="confirm-take"]')).to_be_enabled()
    page.locator('[data-color="blue"]').click()
    expect(page.locator('[data-act="confirm-take"]')).to_be_disabled()
    page.keyboard.press('Escape')
    expect(page.locator('[data-act="confirm-take"]')).to_have_count(0)
    page.locator('[data-row-key="stage1"] .card').last.click()
    page.locator('.sel-preview').click()
    expect(page.locator('#inspect')).to_be_visible()
    page.keyboard.press('Escape')
    page.locator('[data-act="reserve-card"]').click()
    # The reserve is added before its animation and the bot's turn. Wait for
    # the next human turn, then verify undo is immediately available.
    page.wait_for_function('PSGame.G.round === 2 && PSGame.G.turn === 0 && !PSGame.G.acted && !PSGame.UI.busy')
    assert page.evaluate('PSGame.G.players[0].reserve.length') == 1
    assert page.locator('#undo-btn').is_visible()
    reserved = page.evaluate('PSGame.G.players[0].reserve[0]')
    page.once('dialog', lambda d: d.accept())
    page.locator('#menu-btn').click()
    expect(page.locator('#resume-banner')).to_contain_text('A<&>')
    page.once('dialog', lambda d: d.dismiss())
    page.locator('#start-btn').click()
    page.locator('#tutorial-btn').click()
    page.locator('#tut-actions button').filter(has_text='退出教程').click()
    page.reload()
    page.locator('#resume-btn').click()
    assert page.evaluate('PSGame.G.round === 2 && PSGame.G.turn === 0 && !PSGame.G.acted')
    assert page.evaluate('PSGame.G.players[0].reserve[0]') == reserved
    print('PASS home, seat changes, board fitting, score shortcuts, selection, reserve and resume', flush=True)


def room_entry(host, guest):
    host.goto(BASE)
    guest.goto(BASE)
    guest.locator('#online-join').click()
    code = guest.locator('#join-code')
    expect(code).to_be_focused()
    code.fill('??')
    code.press('Enter')
    expect(code).to_have_attribute('aria-invalid', 'true')
    expect(guest.locator('#lobby')).to_be_hidden()
    guest.keyboard.press('Escape')
    expect(guest.locator('#online-join')).to_be_focused()
    host.locator('#online-create').click()
    host.wait_for_function('Net.isOpen()')
    room = host.locator('#lobby-code').inner_text()
    for value in (host.url, room.lower()):
        guest.locator('#online-join').click()
        code.fill(value)
        code.press('Enter')
        guest.wait_for_function('Net.isOpen()')
        expect(guest.locator('#lobby-code')).to_have_text(room)
        expect(host.locator('.lr-row:not(.lr-empty)')).to_have_count(2)
        expect(guest.locator('.lobby-exp')).to_be_hidden()
        guest.locator('#lobby-leave').click()
    for w in (320, 393, 768):
        host.set_viewport_size({'width': w, 'height': 717})
        assert host.evaluate('''() => {
          const [a, b] = [...document.querySelectorAll('.exp-toggle')].map(e => e.getBoundingClientRect());
          return a.right < b.left && b.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
        }''')
    host.locator('#lobby-leave').click()
    print('PASS inline validation, joining by URL and code, lobby layout', flush=True)


with sync_playwright() as p:
    browser = getattr(p, ENGINE).launch()
    errors = []

    def phone():
        pg = browser.new_page(viewport={'width': 393, 'height': 717}, is_mobile=True,
                              has_touch=True, locale='zh-CN', service_workers='block')
        pg.on('pageerror', lambda e: errors.append(str(e)))
        return pg

    try:
        local = phone()
        home_and_game(local)
        local.close()
        room_entry(phone(), phone())
        assert not errors, errors
    finally:
        browser.close()
