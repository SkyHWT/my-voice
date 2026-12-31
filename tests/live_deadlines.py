"""Optional wall-clock checks on three isolated loopback servers. About two minutes."""
from concurrent.futures import ThreadPoolExecutor
import time
from test_live import Fixture
from fake_iris import local_signalling


def live():
    with Fixture() as f, local_signalling(f.fake):
        f.ice = []
        start = time.monotonic()
        f.start()
        assert f.offer()[0] == 200
        seq = 0
        while not f.deleted.wait(5):
            seq += 1
            assert time.monotonic()-start < 124
            f.pulse(seq,2)
        elapsed = time.monotonic()-start
        assert 119.9 <= elapsed < 122
        assert [m for m,_ in f.calls] == ['POST','DELETE']
        assert abs(f.service.budget.used-4) < .001
        print(f'Live TTL: DELETE after {elapsed:.3f}s, 2 live seconds charged 4 units.',flush=True)


def upload(timeout):
    with Fixture() as f:
        f.fake.gateway.poll = .65
        f.fake.scenario = 'queue' if timeout else 'ok'
        f.fake.delay = 0 if timeout else 49
        start = time.monotonic()
        status, _ = f.upload()
        elapsed = time.monotonic()-start
        assert f.fake.count('post') == 1
        if timeout:
            assert 74.9 <= elapsed < 77 and status == 504
            assert f.fake.canceled.wait(1) and f.fake.count('cancel') == 1
        else:
            assert 49 <= elapsed < 75 and status == 200
        print(f'Upload: HTTP {status} after {elapsed:.3f}s, {f.fake.count("cancel")} cancels.',flush=True)


if __name__ == '__main__':
    with ThreadPoolExecutor(max_workers=3) as pool:
        for task in (pool.submit(live),pool.submit(upload,False),pool.submit(upload,True)):
            task.result()
