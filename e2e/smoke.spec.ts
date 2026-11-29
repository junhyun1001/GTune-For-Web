import { expect, test } from '@playwright/test';

test.describe('GTune For Web — production build smoke tests (/GTune-For-Web/)', () => {
  test('loads subpath bundle with zero errors and renders all 5 model layouts', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedResponses: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 400) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto('./');
    await expect(page.getByRole('heading', { name: 'GTune For Web' })).toBeVisible();

    const expectedCounts: Array<[string, number]> = [
      ['GK888B', 82],
      ['GK893B', 87],
      ['GK868B', 68],
      ['GK898B', 108],
      ['GK998B', 108],
    ];

    for (const [model, count] of expectedCounts) {
      await page.getByRole('button', { name: model, exact: true }).click();
      await expect(page.locator('.keyboard-plate .keycap')).toHaveCount(count);
    }

    expect(failedResponses).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('tracks key presses and resets in live key tester mode', async ({ page }) => {
    await page.goto('./');
    await page.getByRole('button', { name: '키 테스트' }).click();
    await expect(page.getByText('확인: 0/82키')).toBeVisible();

    await page.keyboard.press('Escape');
    await page.keyboard.press('KeyA');
    await expect(page.getByText('확인: 2/82키')).toBeVisible();

    await page.getByRole('button', { name: '기록 초기화' }).click();
    await expect(page.getByText('확인: 0/82키')).toBeVisible();
  });

  test('connects to mocked WebHID keyboard and renders firmware and press stats', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      const listeners = new Set<(ev: unknown) => void>();
      const emit = (bytes: Uint8Array) => {
        const copy = new Uint8Array(64);
        copy.set(bytes.subarray(0, 64));
        const ev = { reportId: 0, data: new DataView(copy.buffer) };
        queueMicrotask(() => {
          listeners.forEach((fn) => fn(ev));
        });
      };

      const fakeDevice = {
        vendorId: 0x0483,
        productId: 0x502f,
        productName: 'GK888B RGB E2E',
        opened: false,
        collections: [{ usagePage: 0x008c, usage: 0x0001 }],
        async open() {
          this.opened = true;
        },
        async close() {
          this.opened = false;
        },
        addEventListener(type: string, fn: (ev: unknown) => void) {
          if (type === 'inputreport') listeners.add(fn);
        },
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          if (type === 'inputreport') listeners.delete(fn);
        },
        async sendReport(_id: number, data: ArrayBufferView | ArrayBuffer) {
          const pkt =
            data instanceof ArrayBuffer
              ? new Uint8Array(data)
              : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          const cmd = pkt[1];

          if (cmd === 0xf9) {
            const resp = new Uint8Array(64);
            resp[1] = 0xf9;
            const fw = 'GK888B;V1.99;HW2.0';
            for (let i = 0; i < fw.length; i++) resp[2 + i] = fw.charCodeAt(i);
            emit(resp);
          } else if (cmd === 0xf2) {
            const end = new Uint8Array(64);
            end[1] = 0xf6;
            emit(end);
          } else if (cmd === 0xe3) {
            const chunk = new Uint8Array(64);
            chunk[1] = 0xe3;
            chunk[2] = 4;
            new DataView(chunk.buffer).setUint32(3, 1234, true);
            emit(chunk);
            const end = new Uint8Array(64);
            end[1] = 0xe6;
            emit(end);
          } else if (cmd === 0xe2) {
            const end = new Uint8Array(64);
            end[1] = 0xe6;
            emit(end);
          }
        },
      };

      Object.defineProperty(navigator, 'hid', {
        configurable: true,
        value: {
          async requestDevice() {
            return [fakeDevice];
          },
          async getDevices() {
            return [];
          },
          addEventListener() {},
          removeEventListener() {},
        },
      });
    });

    await page.goto('./');
    await page.getByRole('button', { name: 'USB 키보드 연결 (WebHID)' }).click();

    await expect(page.getByText('GK888B RGB (82키 75%)')).toBeVisible();
    await expect(page.getByText('V1.99 (HW HW2.0)')).toBeVisible();
    await expect(page.getByText('1,234회', { exact: true })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
