"""Offline, muted Chrome test of the agent. Run python3 -B tests/browser_helper.py [--screens DIR] [--width N]."""
import argparse
from http.server import ThreadingHTTPServer
from pathlib import Path
import tempfile
from unittest.mock import patch

from browser import LocalOnly, ROOT, agent, check
from browser_conversation import Provider, session, silence, wav
import listen
from test_listen import URL, running

GOAL = "Return a jacket. I have the receipt. I'm deaf."
SHOP = ('Hi there. Picking up a repair. What name is it under?', 'Found it. We called you on Monday, but nobody answered.',
        "No problem. I've made a note. It comes to $65 and it's ready now. Is that okay?")


def line(text='', tone='calm'):
    return dict(text=text, tone=tone)


class Model:
    """Scripted answers. The plan, the checks and the page are the real ones."""
    down = False

    def __init__(self):
        self.asked = []

    def __call__(self, *args):
        return []

    def ask(self, system, payload, form, timeout, think=True):
        self.asked.append(payload)
        if self.down:
            raise OSError
        if 'turns' not in payload:
            return dict(todo=['Pick up my bike', 'Ask them to text, not call'], questions=['What name is the bike under?'],
                        first=line("Hi! I'm here to pick up my bike."), second=line('It was due a week ago.', 'sad'), third=line())
        said = [turn['text'] for turn in payload['turns'] if turn['who'] == 'partner'][-1]
        row = dict(read='They want an answer.', action='reply', question='', first=line(), second=line(), third=line(), done=[])
        if 'name' in said and not payload['facts']:
            return dict(row, action='ask_user', question='What name is the bike under?')
        if 'name' in said:
            return dict(row, first=line("It's under Alex Kim."), second=line("Alex Kim. I've been waiting a week for this.", 'angry'))
        if 'Monday' in said:
            return dict(row, first=line("I'm deaf, so please text me next time.", 'gentle'), second=line('My order is 88213.'))
        return dict(row, first=line('Yes, sixty five is fine. Thank you!', 'happy'), second=line('Not yet. Why did it take so long?'), done=[1])


def plan(page, goal):
    page.type('#helper-goal', goal)
    page.click('#helper-start')
    page.wait("!q('#helper-plan').hidden")


def sample(page, fake, model, spoken, size):
    page.open(*size)
    page.wait("q('#start-agent') && !q('#start-agent').hidden")
    page.image('agent-front')
    page.click('#start-agent')
    page.wait("document.activeElement.id==='helper-goal'")
    page.image('agent-goal')
    fake.text = SHOP[0]
    page.click('#helper-sample')
    page.wait("q('#helper-lines button')")
    page.wait("q('#helper-next form')", 20)
    check(page.js("q('#helper-next input').value") == 'Alex Kim' and 'won’t guess' in page.js("q('#helper-next').innerText"), 'It should ask')
    page.image('agent-asks')
    page.click('#helper-next form button')
    for step, pick in enumerate((2, 1, 1)):
        count = (2, 1, 2)[step]
        page.wait(f"partners().length==={step + 1} && document.querySelectorAll('#helper-next .quick').length==={count}", 20)
        page.image(f'agent-step-{step}')
        check(len(spoken) == step, 'Only Speak may speak')
        fake.text = SHOP[min(step + 1, 2)]
        page.click(f'#helper-next .quick:nth-of-type({pick})')
        page.wait("q('#words').value")
        check(page.js("!q('#feel').hidden"), 'Offer the same words with another feeling')
        check(len(spoken) == step, 'A tapped line must wait for Speak')
        page.click('#speak')
        page.wait(f"document.querySelectorAll('#turns li[data-who=you]').length==={step + 1} && q('#helper-next').hidden", 20)
    check('a number nobody gave' not in page.js("q('#helper-next').innerText"), 'Stale step')
    page.wait("state()==='off'")
    check('New goal' in page.js("q('#listen-status').textContent"), 'Say what to do next')
    check(page.js("[...document.querySelectorAll('#helper-todo input')].map(b=>b.checked).join()") == 'false,true', 'Wrong list')
    check('1 thing is still open' in page.js("q('#helper-status').textContent"), 'Take a last look at the plan')
    check(page.js("!q('#conversation-jump').offsetWidth"), 'The floating button can cover the last message')
    page.image('agent-over')
    page.click('#helper-todo li:first-child input')
    page.wait("q('#helper-todo input').checked && q('#helper-status').textContent.startsWith('Everything')")
    page.image('agent-done')


def remembers(page, fake, model, spoken, size):
    page.open(*size)
    page.wait("q('#helper-plan') && !q('#helper-plan').hidden")
    page.click('#start-agent')
    check('remembers' in page.js("q('#helper-status').textContent") and page.js("q('#helper-todo input').checked"), 'The visit was lost')
    page.click('#helper-forget')
    page.wait("!q('#helper-form').hidden && q('#helper-status').textContent.startsWith('Forgotten')")
    page.open(*size)
    page.wait("q('#start-agent') && !q('#start-agent').hidden")
    check(page.js("q('#helper-plan').hidden"), 'It should have been forgotten')


def agreement(page, fake, model, spoken, size):
    """Captions alone were agreed to. An agent that reads them needs a new yes."""
    page.open(*size)
    page.wait("q('#start-agent') && !q('#start-agent').hidden")
    page.click('#start-agent')
    page.click('#listen')
    page.wait("state()==='asking'")
    check(page.js("q('#listen-agent').hidden"), 'No agent yet')
    page.click('#listen-agree')
    page.wait("state()==='listening'")
    plan(page, GOAL)
    page.wait("state()==='off'")
    check(page.js("tracks.every(t=>t.readyState==='ended')"), 'The microphone stayed on')
    page.click('#listen')
    page.wait("state()==='asking' && !q('#listen-agent').hidden")
    page.image('agent-agreement')
    fake.text = SHOP[1]
    page.click('#listen-agree')
    # Nobody presses anything here.
    page.wait("partners().length && document.querySelectorAll('#helper-next .quick').length", 25)
    check(model.asked[-1]['goal'] == GOAL and model.asked[-1]['turns'][-1]['text'] == SHOP[1], 'The agent read something else')
    page.click('#listen')
    page.wait("state()==='off'")
    check(not page.js("q('#helper-status').textContent.includes('Before you go')"), 'Nothing was said yet')
    page.click('#conversation-clear')
    page.wait("q('#helper-next').hidden && !q('#turns li')")
    page.click('#helper-forget')
    page.wait("!q('#helper-form').hidden")


def rests(page, fake, model, spoken, size):
    page.open(*size)
    page.wait("q('#start-agent') && !q('#start-agent').hidden")
    page.type('#words', 'Return my jacket')
    page.click('#start-agent')
    page.click('#helper-mine')
    check(page.js("q('#helper-goal').value") == 'Return my jacket', 'The signed words were not used')
    model.down = True
    page.click('#helper-start')
    page.wait("q('#helper-status').textContent.includes('can’t answer right now')")
    check(page.js("!q('#helper-start').disabled && q('#helper-goal').value==='Return my jacket'"), 'The goal was lost')
    model.down = False


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--screens', type=Path)
    cli.add_argument('--width', type=int, choices=(390, 1440), help='Test one size only')
    args = cli.parse_args()
    if args.screens:
        args.screens = args.screens.resolve()
        if args.screens.is_relative_to(ROOT):
            cli.error('Choose a screenshot folder outside this repository.')
        args.screens.mkdir(parents=True, exist_ok=True)
    spoken, model, failures = [], Model(), []

    def speech(text, tone, **options):
        spoken.append((text, tone))
        return wav(silence(4))

    with tempfile.TemporaryDirectory() as folder, running(ThreadingHTTPServer(('127.0.0.1', 0), Provider)) as fake:
        gateway = listen.Gateway(URL, host='127.0.0.1', port=fake.server_port)
        app = agent.Agent(('127.0.0.1', 0), data_dir=folder, listen_gateway=gateway, connector=model)
        app.RequestHandlerClass = LocalOnly
        with patch.object(agent, 'can_speak', return_value=True), patch.object(agent.voice, 'synthesize', speech), \
                session(app, Path(folder), args.screens) as page:
            for size in [(390, 844), (1440, 900)]:
                if args.width not in (None, size[0]):
                    continue
                for test in (sample, remembers, agreement, rests):
                    fake.calls, fake.status, fake.text = [], 200, 'Hello.'
                    spoken.clear()
                    app.quotas.__init__()
                    try:
                        test(page, fake, model, spoken, size)
                        page.layout()
                        print(size, test.__name__, 'passed', flush=True)
                    except AssertionError as error:
                        failures.append(f"{size} {test.__name__}: {error} {page.js('''[state(),q('#helper')?.innerText,q('#helper-next')?.innerText]''')}")
                        print(failures[-1], flush=True)
                        if args.screens:
                            page.errors.clear()
                            page.image('failed-' + test.__name__)
    check(not failures, '\n'.join(failures))


if __name__ == '__main__':
    main()
