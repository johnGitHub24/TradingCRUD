/**
 * 【職責】TradingCRUD 操作手冊劇本（自動截圖＋紅框標註）：Vite 登入 → 訂單列表 → 篩選 → 新增 Modal。
 * 【技巧】run 只寫「使用者做什麼」；共用動作在 build-manual.mjs 的 ui；callout 找不到就讓產生失敗。
 * 【概念】EOS 機制 5（Vite 前台：BE :8083 ＋ FE :5173）；真開埠後 .\docs\run-manual.ps1 重產。
 * Minimal 版：只涵蓋 Happy Path；批次新增／批次刪除等進階操作日後再補章節。
 * 金樣：FinTechDemo（Vite）。
 */

export const config = {
  baseUrl: 'http://localhost:5173'
};

export const meta = {
  title: 'TradingCRUD 操作手冊',
  subtitle: 'Vue 3 + Vite 前台：JWT 登入 → 訂單 CRUD 列表（自動截圖產生）',
  home: '/',
  prereq: [
    { item: '前台', value: 'http://localhost:5173/login', note: '`cd frontend && npm run dev`（Vite）' },
    { item: '後端', value: 'http://localhost:8083', note: 'Gradle `bootRun`（勿對 *Application 綠箭頭）；H2 dev' },
    { item: '驗證', value: 'check.ps1', note: '單元＋整合不進本手冊' }
  ],
  accounts: [
    { user: 'admin', password: 'admin123', role: 'ADMIN', note: '可新增／編輯／刪除／批次操作' }
  ]
};

export const chapters = [
  { id: 'start', title: '開始：登入' },
  { id: 'orders', title: '訂單管理：列表、篩選、新增' }
];

export const outcomes = [];

export const steps = [
  {
    id: 'login',
    chapter: 'start',
    title: '登入頁',
    shot: 'full',
    async run({ ui }) {
      await ui.goto('/login');
      await ui.clearStorage();
      await ui.open('/login', 'input[autocomplete="username"]');
    },
    callouts: [
      { sel: 'input[autocomplete="username"]', text: '帳號欄：預設測試帳號 admin' },
      { sel: 'input[autocomplete="current-password"]', text: '密碼欄：admin123' },
      { sel: 'form button[type="submit"]', text: '登入：成功後寫入 JWT 並導向訂單頁' }
    ],
    purpose: '所有訂單功能都要先登入（JWT HS256）；401 只在登入頁顯示錯誤，不觸發全域登出。',
    ops: ['開啟 http://localhost:5173/login', '輸入 admin／admin123', '按「登入」'],
    expect: '導向 /orders，導覽列顯示 admin 與 ADMIN 角色徽章。',
    cases: [],
    api: 'POST /api/v1/auth/login',
    traceKey: null
  },
  {
    id: 'orders-overview',
    chapter: 'orders',
    title: '訂單列表全貌',
    shot: 'full',
    async run({ ui }) {
      await ui.fill('input[autocomplete="username"]', 'admin');
      await ui.fill('input[autocomplete="current-password"]', 'admin123');
      await ui.click('form button[type="submit"]');
      await ui.page.waitForFunction(() => location.pathname.startsWith('/orders'), { timeout: 15000 });
      await ui.page.waitForSelector('table.table tbody tr', { visible: true, timeout: 15000 });
      await ui.page.waitForNetworkIdle({ idleTime: 300, timeout: 10000 }).catch(() => {});
    },
    callouts: [
      { sel: '[data-testid="nav-glossary"]', text: '名詞小辭典：本倉專有名詞白話表（導覽列最前）' },
      { sel: '[data-testid="nav-manual"]', text: '操作手冊：新分頁開啟本手冊' },
      { sel: 'input[placeholder="BTCUSDT"]', text: '篩選：標的（需按「查詢」才送出）' },
      { sel: 'table.table', text: '訂單表：ADMIN 多出勾選與操作欄' },
      { sel: '.card-footer', text: '分頁 footer：總筆數、上一頁／下一頁' }
    ],
    purpose: '登入後的主工作區：篩選區在上、表格在中、分頁在下。',
    ops: ['登入後自動進入訂單管理', '確認表格有資料（H2 seed）'],
    expect: '看到訂單表與「共 N 筆」。',
    cases: [],
    api: 'GET /api/v1/orders?page=&size=&symbol=&status=',
    traceKey: null
  },
  {
    id: 'filter',
    chapter: 'orders',
    title: '以標的／狀態篩選',
    shot: 'full',
    async run({ ui, state }) {
      await ui.fill('input[placeholder="BTCUSDT"]', 'BTCUSDT');
      const r = await ui.clickAndWait('.card-body .btn-secondary', (u, m) => m === 'GET' && u.includes('/api/v1/orders'));
      state.filterStatus = r.status;
    },
    callouts: [
      { sel: 'input[placeholder="BTCUSDT"]', text: '輸入標的 BTCUSDT' },
      { sel: '.card-body .btn-secondary', text: '按「查詢」才呼叫 API（手動搜尋模式）' },
      { sel: 'table.table', text: '表格只剩符合條件的列' }
    ],
    purpose: '輸入框只更新 filters，不自動查詢；點「查詢」才 GET 一次，減少請求。',
    ops: ['標的欄輸入 BTCUSDT', '按「查詢」'],
    expect: (s) => `GET /api/v1/orders HTTP ${s.filterStatus ?? '?'}；列表更新。`,
    cases: [],
    api: 'GET /api/v1/orders?symbol=BTCUSDT',
    traceKey: null
  },
  {
    id: 'create-modal',
    chapter: 'orders',
    title: '新增訂單 Modal（僅 ADMIN）',
    shot: 'viewport',
    keepScroll: true,
    async run({ ui }) {
      await ui.page.evaluate(() => window.scrollTo(0, 0));
      await ui.click('div.d-flex.gap-2 > button.btn-primary');
      await ui.page.waitForSelector('.modal.show .modal-content', { visible: true, timeout: 5000 });
      await ui.sleep(300);
    },
    callouts: [
      { sel: '.modal.show .modal-title', text: 'Modal 標題：新增訂單（編輯時同一個表單）' },
      { sel: '.modal.show form .modal-body', text: '客戶單號、標的、方向、數量、價格' },
      { sel: '.modal.show .modal-footer .btn-primary', text: '儲存：POST 建單；clientOrderId 重複會被後端擋' }
    ],
    purpose: '新增與編輯共用同一個 Modal；一般 USER 看不到「新增訂單」按鈕。',
    ops: ['按右上「新增訂單」', '填寫欄位後按「儲存」（本手冊只示範開啟，不送出）'],
    expect: 'Modal 開啟；取消即可關閉，不影響資料。',
    cases: [],
    api: 'POST /api/v1/orders（本步不送出）',
    traceKey: null
  }
];
