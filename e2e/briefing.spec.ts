import { devices, expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';

import type { BriefingRun } from '../shared/briefing-run';
import type { BriefingPreferences } from '../shared/preferences';
import type { ResearchAnnotations } from '../shared/research-annotations';
import { editions } from '../src/briefings';

function createSilentWavBuffer(): Buffer {
  const sampleRate = 24_000
  const numSamples = 2_400
  const dataSize = numSamples * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  return buffer
}

async function createSamplePdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Reinforcement learning improves reasoning by 5.1 points.', { x: 72, y: 740, size: 14, font });
  page.drawText('Simple harnesses also cut inference cost dramatically.', { x: 72, y: 716, size: 14, font });
  return Buffer.from(await doc.save());
}

test.beforeEach(async ({ page }) => {
  let preferences: BriefingPreferences = {
    expectedRunTime: '08:00',
    keywords: ['自然語言處理', 'AI agents'],
    newsPublishLimit: 10,
    researchPublishLimit: 10,
    scheduleTimezone: 'Asia/Taipei',
  };

  await page.route('**/api/events', async (route) => {
    await route.fulfill({ status: 204 });
  });

  await page.route('**/api/briefing-preferences', async (route) => {
    if (route.request().method() === 'PUT') {
      const submitted = route.request().postDataJSON() as BriefingPreferences;
      preferences = {
        ...submitted,
        keywords: submitted.keywords.map((keyword) => keyword.trim()).filter(Boolean),
      };
    }

    await route.fulfill({
      body: JSON.stringify(preferences),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route('**/api/briefings**', async (route) => {
    const { pathname } = new URL(route.request().url());
    let body: unknown;
    let status = 200;

    if (pathname === '/api/briefings/latest') body = editions[0];
    else if (pathname === '/api/briefings') body = editions;
    else {
      const date = pathname.slice('/api/briefings/'.length);
      body = editions.find((edition) => edition.date === date);
      if (!body) {
        status = 404;
        body = { error: { code: 'BRIEFING_NOT_FOUND' } };
      }
    }

    await route.fulfill({
      body: JSON.stringify(body),
      contentType: 'application/json',
      status,
    });
  });
});

test('opens the lead research and navigates to technology news', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { level: 1, name: '今日簡報' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '今日重點' })).toBeVisible();
  await expect(page.getByText('每日更新', { exact: true }).first()).toBeVisible();

  const lead = page.getByRole('link').and(page.locator('a[href="/research#deepseek-r1"]'));
  await lead.first().click();
  await expect(page).toHaveURL(/\/research#deepseek-r1$/);
  await expect(page.getByRole('heading', { level: 1, name: 'AI／NLP 研究' })).toBeVisible();
  await expect(page).toHaveTitle('AI／NLP 研究 | Daily Briefing');

  const research = page.locator('article#deepseek-r1');
  const paper = research.getByRole('link').and(
    page.locator('a[href="https://arxiv.org/abs/2501.12948"]'),
  );
  await expect(paper).toBeVisible();

  const navigation = page.getByRole('navigation', { name: '主要導覽' });
  await navigation.getByRole('link', { name: '科技新聞', exact: true }).click();
  await expect(page).toHaveURL(/\/news$/);
  await expect(page.getByRole('heading', { level: 1, name: '科技新聞' })).toBeVisible();
  await expect(page.getByRole('article').first()).toBeVisible();
});

test('deletes a news story from its highlight and keeps the edition in the archive', async ({ page }) => {
  const edition = editions[0];
  const item = edition.news[0];
  let deleted = false;

  await page.route('**/api/briefings**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'DELETE') {
      expect(pathname).toBe(`/api/briefings/${edition.date}/articles`);
      expect(request.postDataJSON()).toEqual({ kind: 'news', id: item.id });
      deleted = true;
      await route.fulfill({ status: 204 });
      return;
    }
    const current = deleted ? {
      ...edition,
      highlights: edition.highlights.filter((h) => h.kind !== 'news' || h.id !== item.id),
      news: edition.news.filter((n) => n.id !== item.id),
    } : edition;
    await route.fulfill({ json: pathname === '/api/briefings' ? [current] : current });
  });

  await page.goto('/');
  const story = page.getByRole('article').filter({ has: page.getByRole('heading', { name: item.title, exact: true }) });
  await story.getByRole('button', { name: /刪除/ }).click();
  await expect(page.getByRole('heading', { name: item.title, exact: true })).toHaveCount(0);
  expect(deleted).toBe(true);
  await page.goto('/news');
  await expect(page.getByRole('article')).toHaveCount(edition.news.length - 1);
  await page.goto(`/archive/${edition.date}`);
  await expect(page.getByRole('heading', { name: '今日重點' })).toBeVisible();
  await expect(page.getByRole('heading', { name: item.title, exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: edition.research[0].title })).toBeVisible();
});

test('keeps the research filter after a reload', async ({ page }) => {
  await page.goto('/research');

  const research = page.getByRole('article');
  await expect(page.locator('article#deepseek-r1')).toBeVisible();
  const initialCount = await research.count();
  const filter = page.getByRole('button', { name: '預印本', exact: true });
  await filter.click();

  await expect(page).toHaveURL(
    (url) => url.pathname === '/research' && url.searchParams.get('category') === '預印本',
  );
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('article#deepseek-r1')).toBeVisible();
  const filteredCount = await research.count();
  expect(filteredCount).toBeLessThan(initialCount);

  await page.reload();
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect(research).toHaveCount(filteredCount);
  await expect(page.locator('article#deepseek-r1')).toBeVisible();

  await page.getByRole('button', { name: '全部', exact: true }).click();
  await expect(page).toHaveURL(/\/research$/);
  await expect(research).toHaveCount(initialCount);
});

test('shows problem and method details on research cards when present', async ({ page }) => {
  const structuredEdition = {
    ...editions[0],
    research: [
      {
        ...editions[0].research[0],
        problem: '傳統代理框架預設過多流程限制模型決策。',
        method: '改以極簡原語提供 shell、記憶與計量器。',
      },
      ...editions[0].research.slice(1),
    ],
  };
  await page.route('**/api/briefings', (route) => route.fulfill({ json: [structuredEdition] }));

  await page.goto('/research');
  const firstPaper = page.locator(`article#${structuredEdition.research[0].id}`);
  await expect(firstPaper.getByText('解決問題', { exact: true })).toBeVisible();
  await expect(firstPaper.getByText('傳統代理框架預設過多流程限制模型決策。')).toBeVisible();
  await expect(firstPaper.getByText('提出方法', { exact: true })).toBeVisible();
  await expect(firstPaper.getByText('改以極簡原語提供 shell、記憶與計量器。')).toBeVisible();
  await expect(firstPaper.getByText('主要發現', { exact: true })).toBeVisible();
  await expect(firstPaper.getByText('研究限制', { exact: true })).toBeVisible();
});

test('opens the in-app PDF reader, adds a page note and reading notes, and supports local PDF fallback', async ({ page }) => {
  const edition = editions[0];
  const paper = edition.research[0];
  const pdfBuffer = await createSamplePdfBuffer();
  let stored: ResearchAnnotations = { notes: '', highlights: [], pageNotes: [], updatedAt: null };
  let isFavorite = false;
  let lastOpenedAt: string | null = null;
  let blockProxy = false;

  await page.route('**/api/reading-list', async (route) => {
    const item = {
      editionDate: edition.date,
      researchId: paper.id,
      title: paper.title,
      originalTitle: paper.originalTitle,
      category: paper.category,
      source: paper.source,
      publishedOn: paper.publishedOn,
      url: paper.url,
      ...(paper.conference ? { conference: paper.conference } : {}),
      ...(paper.codeUrl ? { codeUrl: paper.codeUrl } : {}),
      isFavorite,
      favoritedAt: isFavorite ? '2026-12-11T04:05:00.000Z' : null,
      lastReadAt: lastOpenedAt,
      hasNotes: stored.notes.trim().length > 0,
      highlightCount: stored.highlights.length,
      pageNoteCount: stored.pageNotes.length,
      qaCount: 1,
    };
    await route.fulfill({
      json: {
        favorites: isFavorite ? [item] : [],
        recent: lastOpenedAt ? [item] : [],
      },
    });
  });

  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/opened`, async (route) => {
    lastOpenedAt = '2026-12-11T04:00:00.000Z';
    await route.fulfill({
      json: {
        isFavorite,
        favoritedAt: isFavorite ? '2026-12-11T04:05:00.000Z' : null,
        lastOpenedAt,
      },
    });
  });

  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/favorite`, async (route) => {
    const body = route.request().postDataJSON() as { isFavorite: boolean };
    isFavorite = body.isFavorite;
    await route.fulfill({
      json: {
        isFavorite,
        favoritedAt: isFavorite ? '2026-12-11T04:05:00.000Z' : null,
        lastOpenedAt,
      },
    });
  });

  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/annotations`, async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Omit<ResearchAnnotations, 'updatedAt'>;
      stored = { ...body, updatedAt: '2026-12-07T08:00:00.000Z' };
    }
    await route.fulfill({ json: stored });
  });

  let lastTranslatedQuote = '';
  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/translate`, async (route) => {
    const body = route.request().postDataJSON() as { quote: string };
    lastTranslatedQuote = body.quote;
    await route.fulfill({
      json: {
        targetLanguage: 'zh-TW',
        translatedText: '強化學習讓推理表現平均提升 5.1 分，極簡框架也大幅降低推論成本。',
        phrases: [
          {
            phrase: 'improves reasoning by',
            meaning: '讓推理表現提升（特定幅度）',
            note: '學術評測常用來表示相較基線的進步幅度。',
          },
        ],
        translatedAt: '2026-12-08T10:00:00.000Z',
      },
    });
  });

  await page.route('https://huggingface.co/**', async (route) => {
    await route.abort();
  });
  await page.route('https://cdn.jsdelivr.net/**', async (route) => {
    await route.abort();
  });

  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/speech`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      body: createSilentWavBuffer(),
    });
  });

  await page.route('**/api/research-qa/models', async (route) => {
    await route.fulfill({
      json: {
        defaultModelId: 'gemini-4-neon',
        defaultModelLabel: 'Gemini 4 Neon',
        models: [
          { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
          { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
        ],
      },
    });
  });

  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/qa/*`, async (route) => {
    if (route.request().method() === 'DELETE') {
      await route.fulfill({
        json: {
          conversationId: 'e2e-qa-conv-1',
          indexedPages: 1,
          indexedLines: 2,
          skippedReferences: true,
          messages: [],
          updatedAt: '2026-12-09T09:05:00.000Z',
        },
      });
      return;
    }
    await route.continue();
  });

  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/qa`, async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { question: string; effort?: string; model?: string };
      await route.fulfill({
        json: {
          conversationId: 'e2e-qa-conv-1',
          indexedPages: 1,
          indexedLines: 2,
          skippedReferences: true,
          messages: [
            {
              id: 'e2e-turn-1',
              question: body.question,
              answer: '強化學習讓推理分數平均提高 5.1 分 [1]。',
              citations: [
                {
                  index: 1,
                  page: 1,
                  lineStart: 1,
                  lineEnd: 1,
                  quote: 'Reinforcement learning improves reasoning by 5.1 points.',
                  explanation: '第 1 頁第 1 行直接說明推理能力提升 5.1 分。',
                },
              ],
              effort: body.effort ?? 'low',
              model: body.model === 'gemini-4-hydrogen' ? 'Gemini 4 Hydrogen' : 'Gemini 4 Neon',
              askedAt: '2026-12-09T09:00:00.000Z',
            },
          ],
          updatedAt: '2026-12-09T09:00:00.000Z',
        },
      });
      return;
    }
    if (route.request().method() === 'DELETE') {
      await route.fulfill({ status: 204 });
      return;
    }
    await route.fulfill({
      json: {
        conversationId: null,
        indexedPages: 0,
        indexedLines: 0,
        skippedReferences: false,
        messages: [],
        updatedAt: null,
      },
    });
  });

  await page.route(`**/api/briefings/${edition.date}/research/${paper.id}/pdf`, async (route) => {
    if (blockProxy) {
      await route.fulfill({
        status: 502,
        json: { error: { code: 'PDF_UPSTREAM_BLOCKED', message: 'Blocked.' } },
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      body: pdfBuffer,
    });
  });

  await page.goto('/research');
  const card = page.locator(`article#${paper.id}`);
  await card.getByRole('link', { name: '閱讀論文' }).click();

  await expect(page).toHaveURL(new RegExp(`/research/${edition.date}/${paper.id}/read$`));
  await expect(page.getByRole('heading', { level: 1, name: paper.title })).toBeVisible();
  await expect(page.locator('.pdf-page-canvas')).toBeVisible();

  // Click the star button next to the paper title to add it to favorites.
  await page.getByRole('button', { name: '加入收藏' }).click();
  await expect(page.getByRole('button', { name: '取消收藏這篇論文' })).toHaveAttribute('aria-pressed', 'true');

  // Default "單句快選" mode: click sentence 1, then Shift+click sentence 2 to combine both sentences into 1 highlight.
  const firstSentenceSpan = page.locator('.pdf-text-layer span', { hasText: 'Reinforcement learning' }).first();
  const secondSentenceSpan = page.locator('.pdf-text-layer span', { hasText: 'Simple harnesses' }).first();
  await expect(firstSentenceSpan).toBeVisible();
  await expect(secondSentenceSpan).toBeVisible();
  await firstSentenceSpan.click();
  await expect(page.getByRole('heading', { name: '螢光筆重點（1）' })).toBeVisible();
  await expect(page.locator('.reader-annotation-card blockquote')).toContainText(
    'Reinforcement learning improves reasoning by 5.1 points.',
  );

  await secondSentenceSpan.click({ modifiers: ['Shift'] });
  await expect(page.getByRole('heading', { name: '螢光筆重點（1）' })).toBeVisible();
  await expect(page.locator('.reader-annotation-card blockquote')).toContainText(
    'Reinforcement learning improves reasoning by 5.1 points. Simple harnesses also cut inference cost dramatically.',
  );

  // Translate the combined multi-sentence highlight in one click.
  await page.locator('.reader-annotation-card').getByRole('button', { name: '翻譯' }).click();
  await expect(page.getByText('強化學習讓推理表現平均提升 5.1 分，極簡框架也大幅降低推論成本。')).toBeVisible();
  await expect(page.locator('.reader-translation-phrases').getByText('improves reasoning by', { exact: true })).toBeVisible();
  expect(lastTranslatedQuote).toBe(
    'Reinforcement learning improves reasoning by 5.1 points. Simple harnesses also cut inference cost dramatically.',
  );

  // Trigger Kokoro-82M speech playback on the highlight card.
  const speechResponsePromise = page.waitForResponse((response) => (
    response.url().endsWith(`/api/briefings/${edition.date}/research/${paper.id}/speech`)
    && response.status() === 200
  ));
  await page.locator('.reader-annotation-card').getByRole('button', { name: '朗讀第 1 頁英文重點' }).click();
  await speechResponsePromise;

  // Switch to 論文問答 tab, ask a question with selectable model & --effort, and click citation for outline frame.
  await expect(page.getByText('論文四段重點速覽')).toBeVisible();
  await page.getByRole('tab', { name: /論文問答/ }).click();
  await expect(page.getByText('論文四段重點速覽')).toBeVisible();
  await page.getByRole('combobox', { name: '論文問答使用模型' }).selectOption('gemini-4-hydrogen');
  await page.getByRole('button', { name: '中 (medium)' }).click();
  await page.getByLabel('向這篇論文提問').fill('這篇論文提升多少推理分數？');
  await page.getByRole('button', { name: '送出提問' }).click();
  await expect(page.getByText(/強化學習讓推理分數平均提高 5\.1 分/)).toBeVisible();
  await expect(page.getByText('Gemini 4 Hydrogen · medium')).toBeVisible();
  await page.getByRole('button', { name: /\[1\] 第 1 頁・第 1 行/ }).click();
  await expect(page.locator('.pdf-citation-outline-box')).toBeVisible();
  await page.getByRole('button', { name: '刪除問答「這篇論文提升多少推理分數？」' }).click();
  await expect(page.getByText(/強化學習讓推理分數平均提高 5\.1 分/)).not.toBeVisible();
  await expect(page.locator('.pdf-citation-outline-box')).toHaveCount(0);

  // Switch back to 筆記與標註 tab without scrolling past Q&A history.
  await page.getByRole('tab', { name: /筆記與標註/ }).click();
  await expect(page.getByRole('heading', { name: '螢光筆重點（1）' })).toBeVisible();

  await page.getByRole('button', { name: '頁面註解' }).click();
  await page.locator('.pdf-page').click({ position: { x: 180, y: 200 } });
  const dialog = page.getByRole('dialog', { name: '新增第 1 頁註解' });
  await dialog.getByRole('textbox').fill('第一頁重點備忘');
  await dialog.getByRole('button', { name: '加入註解' }).click();
  await expect(page.getByText('第一頁重點備忘')).toBeVisible();

  await page.getByLabel('個人閱讀筆記（支援 Markdown）').fill('整體結論整理');
  await page.getByRole('button', { name: '儲存筆記' }).click();
  await expect(page.getByText('已儲存至本機資料庫。')).toBeVisible();

  const mdDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '匯出 Markdown' }).click();
  const mdDownload = await mdDownloadPromise;
  expect(mdDownload.suggestedFilename()).toBe(`${paper.id}-notes.md`);

  const pdfDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '匯出已標註 PDF' }).click();
  const pdfDownload = await pdfDownloadPromise;
  expect(pdfDownload.suggestedFilename()).toBe(`${paper.id}-annotated.pdf`);

  // Verify fallback UI and local PDF upload recovery when proxy is blocked.
  blockProxy = true;
  await page.reload();
  await expect(page.getByRole('heading', { name: '無法自動載入論文 PDF' })).toBeVisible();
  await expect(page.getByRole('link', { name: '開啟原文網頁' }).first()).toHaveAttribute('href', paper.url);
  await page.getByLabel('選擇本機 PDF 檔案').setInputFiles({
    name: 'manual-download.pdf',
    mimeType: 'application/pdf',
    buffer: pdfBuffer,
  });
  await expect(page.getByText(/來源：本機上傳 PDF/)).toBeVisible();
  await expect(page.locator('.pdf-page-canvas')).toBeVisible();

  // Navigate to "近期閱讀" right next to "研究" in the header nav and verify favorites + recent sections.
  const nav = page.getByRole('navigation', { name: '主要導覽' });
  await nav.getByRole('link', { name: '近期閱讀', exact: true }).click();
  await expect(page).toHaveURL(/\/reading$/);
  await expect(page.getByRole('heading', { name: '已收藏論文（1）' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '近期閱讀紀錄（1）' })).toBeVisible();
  await expect(page.getByText('1 筆螢光筆').first()).toBeVisible();
  await expect(page.getByRole('link', { name: '繼續閱讀' }).first()).toHaveAttribute(
    'href',
    `/research/${edition.date}/${paper.id}/read`,
  );
});

test('opens an edition from the archive', async ({ page }) => {
  await page.goto('/');

  const navigation = page.getByRole('navigation', { name: '主要導覽' });
  await navigation.getByRole('link', { name: '歷史簡報', exact: true }).click();
  await expect(page).toHaveURL(/\/archive$/);
  await expect(page.getByRole('heading', { level: 1, name: '歷史簡報' })).toBeVisible();

  const edition = page.getByRole('link').and(page.locator('a[href="/archive/2026-11-26"]'));
  await edition.first().click();
  await expect(page).toHaveURL(/\/archive\/2026-11-26$/);
  await expect(
    page.getByRole('heading', { level: 1, name: '2026 年 11 月 26 日・星期四' }),
  ).toBeVisible();
});

test('recovers when the latest briefing request is retried', async ({ page }) => {
  let attempt = 0;
  await page.route('**/api/briefings/latest', async (route) => {
    attempt += 1;
    await route.fulfill(attempt === 1
      ? {
          body: JSON.stringify({ error: { code: 'DATABASE_UNAVAILABLE' } }),
          contentType: 'application/json',
          status: 503,
        }
      : {
          body: JSON.stringify(editions[0]),
          contentType: 'application/json',
          status: 200,
        });
  });

  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('無法載入簡報');
  await page.getByRole('button', { name: '重試' }).click();

  await expect(page.getByRole('heading', { level: 1, name: '今日簡報' })).toBeVisible();
  expect(attempt).toBe(2);
});

test('updates local preferences while keeping the external schedule boundary explicit', async ({ page }) => {
  await page.goto('/settings');

  await expect(page.getByRole('heading', { level: 1, name: '本機設定' })).toBeVisible();
  await expect(page.getByText('儲存不會自動更改外部排程')).toBeVisible();

  const keywords = page.getByRole('textbox', { name: '關鍵字' });
  await keywords.fill('AI agents\n\n軟體工程 ');
  await expect(page.getByText(/實際收錄可以更少，不會使用舊內容補滿/)).toBeVisible();
  await page.getByRole('spinbutton', { name: '研究摘要（最多）' }).fill('4');
  await page.getByRole('spinbutton', { name: '科技新聞（最多）' }).fill('3');
  await page.getByRole('checkbox', { name: 'ACL', exact: true }).check();
  await page.getByRole('checkbox', { name: 'ICML', exact: true }).check();
  await page.getByRole('spinbutton', { name: 'ICML 每日收錄上限' }).fill('6');
  await page.getByRole('combobox', { name: '時區' }).fill('Asia/Tokyo');
  await page.getByLabel('期望執行時間').fill('09:30');
  await page.getByRole('button', { name: '儲存本機設定' }).click();

  await expect(page.getByText('本機設定已儲存。')).toBeVisible();
  await expect(keywords).toHaveValue('AI agents\n軟體工程');
  const scheduleInstruction = page.getByLabel('每日排程指令（適用 Antigravity / ChatGPT）');
  await expect(scheduleInstruction).toHaveValue(/每天 09:30（Asia\/Tokyo）執行。/);
  await expect(scheduleInstruction).toHaveValue(/Asia\/Taipei 的當日日曆日期（YYYY-MM-DD）設定 targetEditionDate/);
  await expect(scheduleInstruction).toHaveValue(/start_briefing_run[\s\S]+publish_briefing[\s\S]+complete_briefing_run/);
  await expect(scheduleInstruction).toHaveValue(/conferencePublishLimits/);
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'ACL', exact: true })).toBeChecked();
  await expect(page.getByRole('spinbutton', { name: 'ACL 每日收錄上限', exact: true })).toHaveValue('10');
  await expect(page.getByRole('spinbutton', { name: 'ICML 每日收錄上限' })).toHaveValue('6');
  await expect(page.getByRole('spinbutton', { name: 'EMNLP 每日收錄上限' })).toBeDisabled();
});

test('opens schedule status and the briefing linked to a published run', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-26T01:00:00Z'));
  const runs: BriefingRun[] = [
    {
      runId: '00000000-0000-4000-8000-000000000001',
      targetEditionDate: '2026-11-26',
      trigger: 'scheduled',
      status: 'published',
      stage: 'publishing',
      startedAt: '2026-11-26T00:00:00.000Z',
      stageUpdatedAt: '2026-11-26T00:00:40.000Z',
      finishedAt: '2026-11-26T00:01:00.000Z',
      outcome: 'published',
    },
    {
      runId: '00000000-0000-4000-8000-000000000002',
      targetEditionDate: '2026-11-25',
      trigger: 'manual',
      status: 'skipped',
      stage: 'collecting_candidates',
      startedAt: '2026-11-25T00:00:00.000Z',
      stageUpdatedAt: null,
      finishedAt: '2026-11-25T00:01:00.000Z',
      outcome: 'no_new_content',
    },
  ];
  await page.route('**/api/briefing-runs', (route) => route.fulfill({ json: runs }));
  await page.route('**/api/health', (route) => route.fulfill({ json: { status: 'ok', database: 'ok' } }));
  await page.route('**/api/tunnel-health', (route) => route.fulfill({ json: { status: 'not_configured' } }));

  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: '主要導覽' });
  await navigation.getByRole('link', { name: '執行狀態', exact: true }).click();

  await expect(page).toHaveURL(/\/status$/);
  await expect(page.getByRole('heading', { level: 1, name: '排程狀態' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '最近執行紀錄' })).toBeVisible();
  await expect(page.getByText('已發布', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('正常略過', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('手動執行', { exact: true }).first()).toBeVisible();

  await page.getByRole('link').and(page.locator('a[href="/archive/2026-11-26"]')).first().click();
  await expect(page).toHaveURL(/\/archive\/2026-11-26$/);
  await expect(page.getByRole('heading', { level: 1, name: '2026 年 11 月 26 日・星期四' })).toBeVisible();
});

test('shows active spinner within 15 minutes and static timeout notice after 15 minutes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-26T00:25:00Z'));
  const runs: BriefingRun[] = [
    {
      runId: '00000000-0000-4000-8000-000000000011',
      targetEditionDate: '2026-11-26',
      trigger: 'manual',
      status: 'running',
      stage: 'collecting_candidates',
      startedAt: '2026-11-26T00:10:00.000Z',
      stageUpdatedAt: '2026-11-26T00:15:00.000Z',
      finishedAt: null,
      outcome: null,
    },
    {
      runId: '00000000-0000-4000-8000-000000000012',
      targetEditionDate: '2026-11-26',
      trigger: 'scheduled',
      status: 'running',
      stage: 'checking_service',
      startedAt: '2026-11-26T00:00:00.000Z',
      stageUpdatedAt: '2026-11-26T00:05:00.000Z',
      finishedAt: null,
      outcome: null,
    },
  ];
  await page.route('**/api/briefing-runs', (route) => route.fulfill({ json: runs }));
  await page.route('**/api/health', (route) => route.fulfill({ json: { status: 'ok', database: 'ok' } }));
  await page.route('**/api/tunnel-health', (route) => route.fulfill({ json: { status: 'ready' } }));

  await page.goto('/status');
  const history = page.getByRole('region', { name: '最近執行紀錄' });
  const items = history.getByRole('listitem');
  await expect(items.nth(0).getByText('等待回報', { exact: true })).toBeVisible();
  await expect(items.nth(0).getByText('搜尋候選內容', { exact: true })).toBeVisible();
  await expect(items.nth(0).locator('.run-spinner')).toHaveCount(2);

  await expect(items.nth(1).getByText('逾時未回報（可能已中斷）', { exact: true })).toBeVisible();
  await expect(items.nth(1).getByText('檢查本機服務', { exact: true })).toBeVisible();
  await expect(items.nth(1).locator('.run-spinner')).toHaveCount(0);
});

test('clears all briefing runs from the status history header', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-26T01:00:00Z'));
  let runs: BriefingRun[] = [
    {
      runId: '00000000-0000-4000-8000-000000000021',
      targetEditionDate: '2026-11-26',
      trigger: 'scheduled',
      status: 'published',
      stage: 'publishing',
      startedAt: '2026-11-26T00:00:00.000Z',
      stageUpdatedAt: '2026-11-26T00:00:40.000Z',
      finishedAt: '2026-11-26T00:01:00.000Z',
      outcome: 'published',
    },
  ];
  await page.route('**/api/briefing-runs', async (route) => {
    if (route.request().method() === 'DELETE') {
      runs = [];
      await route.fulfill({ status: 204 });
      return;
    }
    await route.fulfill({ json: runs });
  });
  await page.route('**/api/health', (route) => route.fulfill({ json: { status: 'ok', database: 'ok' } }));
  await page.route('**/api/tunnel-health', (route) => route.fulfill({ json: { status: 'ready' } }));

  await page.goto('/status');
  const history = page.getByRole('region', { name: '最近執行紀錄' });
  const clearButton = history.getByRole('button', { name: '刪除全部紀錄' });
  await expect(clearButton).toBeEnabled();
  await clearButton.click();

  await expect(history.getByText('已刪除全部執行紀錄。')).toBeVisible();
  await expect(history.getByText('目前沒有執行紀錄。')).toBeVisible();
  await expect(clearButton).toBeDisabled();
});

test('refreshes database and tunnel health without leaving the status page', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await page.clock.setFixedTime(new Date('2026-11-26T01:00:00Z'));
  let databaseReady = false;
  let tunnelReady = false;
  const unavailable = { error: { code: 'DATABASE_UNAVAILABLE' } };
  await page.route('**/api/briefing-runs', (route) => route.fulfill(databaseReady
    ? { json: [] }
    : { status: 503, json: unavailable }));
  await page.route('**/api/health', (route) => route.fulfill(databaseReady
    ? { json: { status: 'ok', database: 'ok' } }
    : { status: 503, json: unavailable }));
  await page.route('**/api/tunnel-health', (route) => route.fulfill({
    json: { status: tunnelReady ? 'ready' : 'not_ready' },
  }));

  await page.goto('/status');
  await expect(page.getByRole('alert')).toContainText('無法載入執行紀錄');
  await expect(page.getByText('API 有回應，PostgreSQL 目前無法使用。')).toBeVisible();
  const services = page.getByRole('region', { name: '本機服務' });
  await expect(services.getByText('Secure MCP Tunnel 尚未就緒')).toBeVisible();

  databaseReady = true;
  tunnelReady = true;
  await page.getByRole('button', { name: '重新整理' }).click();
  await expect(page.getByText('目前沒有執行紀錄。')).toBeVisible();
  await expect(page.getByText('尚未收到排程回報')).toBeVisible();
  await expect(page.getByText('API 與 PostgreSQL 可用')).toBeVisible();
  await expect(services.getByText('Secure MCP Tunnel 已就緒')).toBeVisible();
  await expect(page.getByRole('button', { name: '開啟選單' })).toBeVisible();
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
});

test('automatically refreshes the home page on SSE publish and on window focus wakeup', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-29T00:00:00Z') });

  let currentEdition = editions[1];
  let releaseSse: () => void = () => {};
  const sseReady = new Promise<void>((resolve) => {
    releaseSse = resolve;
  });
  let sseCalls = 0;

  await page.route('**/api/briefings/latest', async (route) => {
    await route.fulfill({ json: currentEdition });
  });

  await page.route('**/api/events', async (route) => {
    sseCalls += 1;
    if (sseCalls === 1) {
      await sseReady;
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: [
          'retry: 60000',
          'id: 1',
          'event: briefing-update',
          `data: ${JSON.stringify({ id: 1, type: 'briefing-published', date: editions[0].date })}`,
          '',
          '',
        ].join('\n'),
      });
      return;
    }
    await route.fulfill({ status: 204 });
  });

  await page.goto('/');
  await expect(page.getByText('2026 年 11 月 19 日・星期四')).toBeVisible();

  // Broadcast SSE publish and verify the open page updates automatically without manual click
  currentEdition = editions[0];
  releaseSse();
  await expect(page.getByText('2026 年 11 月 26 日・星期四')).toBeVisible();

  // Advance clock past the 30s focus cooldown and simulate waking the window
  currentEdition = {
    ...editions[0],
    date: '2026-12-29',
  };
  await page.clock.fastForward(35_000);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.getByText('2026 年 12 月 29 日・星期二')).toBeVisible();
});

test.describe('mobile reading', () => {
  const { deviceScaleFactor, hasTouch, isMobile, userAgent, viewport } = devices['Pixel 7'];
  test.use({ deviceScaleFactor, hasTouch, isMobile, userAgent, viewport });

  test('opens the navigation menu and fits the home page to the viewport', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1, name: '今日簡報' })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      )
      .toBe(0);

    await page.getByRole('button', { name: '開啟選單' }).click();
    const navigation = page.getByRole('navigation', { name: '主要導覽' });
    await expect(navigation).toBeVisible();
    await navigation.getByRole('link', { name: '研究', exact: true }).click();

    await expect(page).toHaveURL(/\/research$/);
    await expect(page.getByRole('heading', { level: 1, name: 'AI／NLP 研究' })).toBeVisible();
    await expect(page.getByRole('button', { name: '開啟選單' })).toBeVisible();
    await expect(page.locator('#main-content')).toBeFocused();
  });
});
