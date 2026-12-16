const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json({ limit: '100kb' }));

if (!process.env.BOT_TOKEN || !process.env.ADMIN_ID ||
    !process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
  throw new Error('Проверь переменные окружения Render');
}

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
const db = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const ADMIN_ID = String(process.env.ADMIN_ID);
const WEB_APP_URL = 'https://true-store.onrender.com';

const CURRENCY_PACKAGES = [
  ...Array.from({ length: 10 }, (_, i) => (i + 1) * 100000),
  ...Array.from({ length: 9 }, (_, i) => (i + 2) * 1000000)
];

function calculateStars(amount) {
  return Math.ceil(amount * 33 / 1000000);
}

app.use(express.static(path.join(__dirname, 'public')));

function getTelegramUser(initData) {
  if (!initData) throw new Error('Нет данных Telegram');

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const authDate = Number(params.get('auth_date'));
  const now = Date.now() / 1000;

  if (!hash || !authDate || now - authDate > 86400 || authDate > now + 60) {
    throw new Error('Данные Telegram устарели');
  }

  const checkString = [...params.entries()]
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData')
    .update(process.env.BOT_TOKEN)
    .digest();

  const calculated = crypto.createHmac('sha256', secret)
    .update(checkString)
    .digest('hex');

  const a = Buffer.from(calculated, 'hex');
  const b = Buffer.from(hash, 'hex');

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Неверная подпись Telegram');
  }

  const user = JSON.parse(params.get('user') || '{}');

  if (!user.id || !Number.isSafeInteger(Number(user.id))) {
    throw new Error('Пользователь не найден');
  }

  return user;
}

function getUser(req) {
  return getTelegramUser(req.body?.initData);
}

function requireAdmin(user) {
  if (String(user.id) !== ADMIN_ID) {
    throw new Error('Нет доступа к админ-панели');
  }
}

function sendError(res, error, message) {
  console.error(message, error?.message || error);
  return res.status(400).json({
    error: error?.message || message
  });
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('ru-RU');
}

function validUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    .test(String(value || ''));
}

// Приветствие BLACKGRADER после команды /start
bot.onText(/\/start/, async (msg) => {
  await bot.sendMessage(
    msg.chat.id,
    '🖤 BLACKGRADER\n\n' +
    'Добро пожаловать в BLACKGRADER!\n\n' +
    '🎰 Рулетки с шансами на ценные выигрыши.\n\n' +
    '🚘 Возможность выиграть крутые автомобили.\n\n' +
    '💰 Покупка игровых виртов за Telegram Stars.\n\n' +
    '🎁 Бесплатный кейс для каждого игрока.\n\n' +
    '💸 Вывести средства может абсолютно любой игрок!\n\n' +
    'Мы стремимся к честной игре и прозрачным шансам. ' +
    'Все вероятности выигрыша указаны в соответствии с настройками рулеток.\n\n' +
    'Чтобы начать, нажми /start 👇\n\n' +
    'Если команда /start не срабатывает, пожалуйста, ' +
    'немного подожди и попробуй ещё раз.\n\n' +
    '🖤 Добро пожаловать в BLACKGRADER!',
    { reply_markup: { remove_keyboard: true } }
  );

  await bot.sendMessage(msg.chat.id, 'Открывай приложение:', {
    reply_markup: {
      inline_keyboard: [[{
        text: '🛍 Открыть BLACKGRADER',
        web_app: { url: WEB_APP_URL }
      }]]
    }
  });
});

// Магазин автомобилей отключён.
// Каталог автомобилей остаётся доступен администратору
// через /api/admin/data для управления и выдачи.
app.post('/api/catalog', async (req, res) => {
  try {
    getUser(req);
    res.json({ items: [] });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить каталог');
  }
});

// Покупка автомобилей полностью отключена на сервере.
app.post('/api/create-item-order', async (req, res) => {
  try {
    getUser(req);
    return res.status(403).json({
      error: 'Покупка машин отключена. Машины доступны через рулетки.'
    });
  } catch (e) {
    sendError(res, e, 'Покупка машин отключена');
  }
});

// Баланс
app.post('/api/balance', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db
      .from('balances')
      .select('available,frozen')
      .eq('telegram_id', user.id)
      .maybeSingle();

    if (error) throw error;

    res.json({
      available: Number(data?.available || 0),
      frozen: Number(data?.frozen || 0),
      admin: String(user.id) === ADMIN_ID
    });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить баланс');
  }
});

// Инвентарь с ценой продажи
app.post('/api/inventory', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db
      .from('inventory')
      .select('id,item_id,created_at,item_catalog(id,name,price,image_url,sell_price)')
      .eq('telegram_id', user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    res.json({ items: data || [] });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить инвентарь');
  }
});

// Продажа машины из инвентаря
app.post('/api/sell-item', async (req, res) => {
  try {
    const user = getUser(req);
    const inventoryId = String(req.body.inventoryId || '').trim();

    if (!validUuid(inventoryId)) {
      throw new Error('Неверная машина для продажи');
    }

    const { data, error } = await db.rpc('sell_inventory_item', {
      p_telegram_id: Number(user.id),
      p_inventory_id: inventoryId
    });

    if (error) throw error;
    if (data?.ok === false) {
      throw new Error(data.error || 'Продажа не выполнена');
    }

    res.json(data || { ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось продать машину');
  }
});

// Призы LOW-рулетки
app.post('/api/roulette/low/prizes', async (req, res) => {
  try {
    getUser(req);

    const { data, error } = await db
      .from('item_catalog')
      .select('id,name,image_url,sell_price,roulette_chance')
      .eq('roulette_tier', 'low')
      .gt('roulette_chance', 0)
      .order('id');

    if (error) throw error;

    const prizes = data || [];
    const total = prizes.reduce(
      (sum, item) => sum + Number(item.roulette_chance || 0),
      0
    );

    if (prizes.length !== 7 || Math.abs(total - 100) > 0.01) {
      throw new Error('Шансы рулетки настроены неправильно');
    }

    res.json({ items: prizes });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить призы рулетки');
  }
});

// Статус бесплатного кейса и список призов
app.post('/api/roulette/free/prizes', async (req, res) => {
  try {
    const user = getUser(req);

    const [prizesResult, spinResult] = await Promise.all([
      db.from('free_roulette_prizes')
        .select('id,name,image_url,chance,prize_type,item_id,reward_amount')
        .order('id'),
      db.from('free_roulette_spins')
        .select('telegram_id')
        .eq('telegram_id', user.id)
        .maybeSingle()
    ]);

    if (prizesResult.error) throw prizesResult.error;
    if (spinResult.error) throw spinResult.error;

    const prizes = prizesResult.data || [];
    const total = prizes.reduce(
      (sum, prize) => sum + Number(prize.chance || 0),
      0
    );

    if (prizes.length !== 8 || Math.abs(total - 100) > 0.01) {
      throw new Error('Призы бесплатного кейса настроены неправильно');
    }

    res.json({
      items: prizes,
      used: Boolean(spinResult.data)
    });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить бесплатный кейс');
  }
});

// Открытие бесплатного кейса.
// Повторная попытка блокируется SQL-функцией.
app.post('/api/roulette/free/spin', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db.rpc('spin_free_roulette', {
      p_telegram_id: Number(user.id)
    });

    if (error) throw error;

    if (data?.already_used) {
      return res.status(409).json({
        error: 'Бесплатный кейс уже использован',
        already_used: true
      });
    }

    if (!data?.ok) {
      return res.status(400).json({
        error: data?.error || 'Не удалось открыть бесплатный кейс'
      });
    }

    res.json(data);
  } catch (e) {
    sendError(res, e, 'Не удалось открыть бесплатный кейс');
  }
});

// Старый апгрейд отключён
app.post('/api/upgrade', async (req, res) => {
  try {
    getUser(req);
    throw new Error('Апгрейд отключён. Используй рулетку или продай машину.');
  } catch (e) {
    sendError(res, e, 'Апгрейд отключён');
  }
});

// Данные админ-панели
app.post('/api/admin/data', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const [items, orders, withdrawals, inventory] = await Promise.all([
      db.from('item_catalog').select('*').order('name'),
      db.from('orders').select('*')
        .order('id', { ascending: false }).limit(100),
      db.from('withdrawal_requests').select('*')
        .order('created_at', { ascending: false }).limit(100),
      db.from('inventory')
        .select('*,item_catalog(name,price,sell_price)')
        .order('created_at', { ascending: false }).limit(100)
    ]);

    if (items.error) throw items.error;
    if (orders.error) throw orders.error;
    if (withdrawals.error) throw withdrawals.error;
    if (inventory.error) throw inventory.error;

    res.json({
      items: items.data || [],
      orders: orders.data || [],
      withdrawals: withdrawals.data || [],
      inventory: inventory.data || []
    });
  } catch (e) {
    sendError(res, e, 'Ошибка админ-панели');
  }
});

// Сохранение машины администратором
app.post('/api/admin/save-item', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const id = String(req.body.id || '').trim();
    const name = String(req.body.name || '').trim();
    const imageUrl = String(req.body.image_url || '').trim();
    const price = Number(req.body.price);

    if (!id || !name) {
      throw new Error('Заполни ID и название');
    }

    if (!Number.isSafeInteger(price) || price <= 0) {
      throw new Error('Цена должна быть положительным целым числом');
    }

    if (imageUrl && !/^https:\/\/\S+$/i.test(imageUrl)) {
      throw new Error('Ссылка должна начинаться с https://');
    }

    const { error } = await db
      .from('item_catalog')
      .upsert({
        id,
        name,
        image_url: imageUrl || null,
        price
      });

    if (error) throw error;

    res.json({ ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось сохранить машину');
  }
});

// Выдача машины игроку администратором
app.post('/api/admin/grant-item', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const telegramId = Number(req.body.telegramId);
    const itemId = String(req.body.itemId || '');

    if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
      throw new Error('Неверный Telegram ID');
    }

    if (!itemId) throw new Error('Не выбрана машина');

    const { error } = await db.from('inventory').insert({
      telegram_id: telegramId,
      item_id: itemId
    });

    if (error) throw error;

    res.json({ ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось выдать машину');
  }
});

// Создание заявки на вывод игровых виртов
app.post('/api/create-withdrawal', async (req, res) => {
  try {
    const user = getUser(req);

    const amount = Number(req.body.amount);
    const nickname = String(req.body.gameNickname || '').trim();
    const bankAccount = String(req.body.gameBankAccount || '').trim();
    const server = String(req.body.gameServer || '').trim();

    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error('Укажи правильную сумму');
    }

    if (!nickname || !bankAccount || !server) {
      throw new Error('Заполни все поля');
    }

    const { data, error } = await db.rpc('create_withdrawal', {
      p_telegram_id: user.id,
      p_amount: amount,
      p_game_nickname: nickname,
      p_game_bank_account: bankAccount,
      p_game_server: server
    });

    if (error) throw error;

    await bot.sendMessage(
      ADMIN_ID,
      `💸 Новая заявка на вывод\nИгрок: ${user.id}\nСумма: ${formatNumber(amount)}\nНик: ${nickname}\nСчёт: ${bankAccount}\nСервер: ${server}`
    );

    res.json(data || { ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось создать заявку');
  }
});

// Заявки игрока
app.post('/api/withdrawals', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db
      .from('withdrawal_requests')
      .select('*')
      .eq('telegram_id', user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    res.json({ withdrawals: data || [] });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить заявки');
  }
});
// Покупка виртов за Telegram Stars.
// Игровой ник и банковский счёт больше не требуются.
app.post('/api/create-order', async (req, res) => {
  try {
    const user = getUser(req);
    const amount = Number(req.body.amount);

    if (!CURRENCY_PACKAGES.includes(amount)) {
      throw new Error('Выбери доступный пакет');
    }

    const stars = calculateStars(amount);

    const { data: order, error } = await db
      .from('orders')
      .insert({
        telegram_user_id: String(user.id),
        amount,
        package_amount: amount,
        stars_price: stars,
        game_nickname: null,
        game_bank_account: null,
        order_type: 'currency',
        status: 'pending'
      })
      .select('id')
      .single();

    if (error) throw error;

    await bot.sendInvoice(
      user.id,
      `BLACKGRADER: ${formatNumber(amount)} виртов`,
      `Покупка ${formatNumber(amount)} игровых виртов`,
      `ts_order_${order.id}_${user.id}`,
      '',
      'XTR',
      [{ label: `${formatNumber(amount)} виртов`, amount: stars }]
    );

    res.json({ ok: true, stars });
  } catch (e) {
    sendError(res, e, 'Не удалось создать заказ');
  }
});

// Проверка оплаты Telegram Stars
bot.on('pre_checkout_query', async (query) => {
  try {
    const match = String(query.invoice_payload || '').match(
      /^ts_order_(\d+)_(\d+)$/
    );

    if (!match || String(query.from.id) !== match[2]) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Неверный заказ'
      });
    }

    const orderId = Number(match[1]);

    const { data: order, error } = await db
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .eq('telegram_user_id', String(query.from.id))
      .eq('order_type', 'currency')
      .eq('status', 'pending')
      .single();

    if (error || !order) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Заказ не найден или уже оплачен'
      });
    }

    const expectedStars = calculateStars(Number(order.amount));

    if (
      Number(query.total_amount) !== expectedStars ||
      query.currency !== 'XTR'
    ) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Сумма оплаты не совпадает'
      });
    }

    await bot.answerPreCheckoutQuery(query.id, true);
  } catch (e) {
    console.error('Pre-checkout error:', e.message);

    try {
      await bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Не удалось проверить заказ'
      });
    } catch (_) {}
  }
});

// Успешная оплата виртов с автоматическим начислением
bot.on('message', async (msg) => {
  if (!msg.successful_payment) return;

  try {
    const payment = msg.successful_payment;

    const match = String(payment.invoice_payload || '').match(
      /^ts_order_(\d+)_(\d+)$/
    );

    if (!match || String(msg.from.id) !== match[2]) {
      throw new Error('Неверные данные платежа');
    }

    const orderId = Number(match[1]);

    const { data: order, error: findError } = await db
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .eq('telegram_user_id', String(msg.from.id))
      .eq('order_type', 'currency')
      .maybeSingle();

    if (findError) throw findError;
    if (!order) throw new Error('Заказ не найден');

    const expectedStars = calculateStars(Number(order.amount));

    if (
      payment.currency !== 'XTR' ||
      Number(payment.total_amount) !== expectedStars
    ) {
      throw new Error('Сумма платежа не совпадает');
    }

    if (order.status === 'paid') {
      await bot.sendMessage(
        msg.chat.id,
        '✅ Этот заказ уже оплачен. Повторного начисления не будет.'
      );
      return;
    }

    if (order.status !== 'pending') {
      throw new Error('Заказ не ожидает оплаты');
    }

    const { data: result, error: processError } = await db.rpc(
      'process_stars_order',
      {
        p_order_id: orderId,
        p_telegram_id: Number(msg.from.id),
        p_charge_id: payment.telegram_payment_charge_id
      }
    );

    if (processError) throw processError;

    if (!result?.ok) {
      throw new Error('Не удалось начислить вирты');
    }

    if (result.already_paid) {
      await bot.sendMessage(
        msg.chat.id,
        '✅ Этот заказ уже обработан. Повторного начисления не будет.'
      );
      return;
    }

    await bot.sendMessage(
      msg.chat.id,
      `🎉 Оплата прошла успешно!\n\n` +
      `⭐ Оплачено: ${payment.total_amount}\n` +
      `💰 Начислено: ${formatNumber(result.credited)} виртов\n\n` +
      `Вирты уже поступили на твой баланс BLACKGRADER!`
    );

    await bot.sendMessage(
      ADMIN_ID,
      `💰 Новая успешная покупка\n\n` +
      `Игрок: ${msg.from.id}\n` +
      `Оплачено: ${payment.total_amount} ⭐\n` +
      `Начислено: ${formatNumber(result.credited)} виртов\n` +
      `Заказ: ${orderId}`
    );

  } catch (e) {
    console.error('Payment processing error:', e.message);

    await bot.sendMessage(
      msg.chat.id,
      '⚠️ Оплата получена, но возникла ошибка обработки. ' +
      'Не оплачивай повторно. Обратись в поддержку.'
    );

    try {
      await bot.sendMessage(
        ADMIN_ID,
        `⚠️ Ошибка обработки оплаты\n` +
        `Игрок: ${msg.from.id}\n` +
        `Ошибка: ${e.message}\n` +
        `Проверь заказ в Supabase.`
      );
    } catch (notifyError) {
      console.error('Admin notification error:', notifyError.message);
    }
  }
});

// Запуск низкой рулетки
app.post('/api/roulette/low/spin', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db.rpc('spin_low_roulette', {
      p_telegram_id: Number(user.id)
    });

    if (error) throw error;

    if (data?.ok === false) {
      return res.status(400).json({
        error: data.error || 'Не удалось запустить рулетку'
      });
    }

    res.json(data);
  } catch (e) {
    sendError(res, e, 'Не удалось запустить рулетку');
  }
});

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'TRUE STORE' });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`TRUE STORE запущен на порту ${PORT}`);
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled rejection:', error);
});
