const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json({ limit: '100kb' }));

if (
  !process.env.BOT_TOKEN ||
  !process.env.ADMIN_ID ||
  !process.env.SUPABASE_URL ||
  !process.env.SUPABASE_SECRET_KEY
) {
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

  if (
    !hash ||
    !authDate ||
    now - authDate > 86400 ||
    authDate > now + 60
  ) {
    throw new Error('Данные Telegram устарели');
  }

  const checkString = [...params.entries()]
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');

  const secret = crypto
    .createHmac('sha256', 'WebAppData')
    .update(process.env.BOT_TOKEN)
    .digest();

  const calculated = crypto
    .createHmac('sha256', secret)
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
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(value || '')
  );
}

bot.onText(/\/start/, async (msg) => {
  await bot.sendMessage(
    msg.chat.id,
    '🖤 Добро пожаловать в TRUE STORE!\n\nМагазин BLACK RUSSIA.',
    { reply_markup: { remove_keyboard: true } }
  );

  await bot.sendMessage(msg.chat.id, 'Открывай приложение:', {
    reply_markup: {
      inline_keyboard: [[
        {
          text: '🛍 Открыть BLACKGRADER',
          web_app: { url: WEB_APP_URL }
        }
      ]]
    }
  });
});

// Каталог машин
app.post('/api/catalog', async (req, res) => {
  try {
    getUser(req);

    const { data, error } = await db
      .from('item_catalog')
      .select('id,name,price,image_url')
      .gt('price', 0)
      .order('price', { ascending: true });

    if (error) throw error;

    res.json({ items: data || [] });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить каталог');
  }
});

// Покупка машины за игровые вирты
app.post('/api/create-item-order', async (req, res) => {
  try {
    const user = getUser(req);
    const itemId = String(req.body.itemId || '');

    if (!itemId) throw new Error('Не выбрана машина');

    const { data, error } = await db.rpc('buy_catalog_item_v2', {
      p_telegram_id: user.id,
      p_item_id: itemId
    });

    if (error) throw error;

    res.json(data || { ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось купить машину');
  }
});

// Баланс игрока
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

// Инвентарь
app.post('/api/inventory', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db
      .from('inventory')
      .select('id,item_id,created_at,item_catalog(id,name,price,image_url)')
      .eq('telegram_id', user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    res.json({ items: data || [] });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить инвентарь');
  }
});

// Апгрейд: ставка машиной или виртами
app.post('/api/upgrade', async (req, res) => {
  try {
    const user = getUser(req);

    const stakeType = String(req.body.stakeType || '');
    const inventoryId = req.body.inventoryId
      ? String(req.body.inventoryId)
      : null;
    const stakeAmount = Number(req.body.stakeAmount || 0);
    const targetItemId = req.body.targetItemId
      ? String(req.body.targetItemId)
      : null;
    const desiredChance = req.body.desiredChance == null
      ? null
      : Number(req.body.desiredChance);

    if (!['car', 'virts'].includes(stakeType)) {
      throw new Error('Выбери ставку');
    }

    if (stakeType === 'car' && !validUuid(inventoryId)) {
      throw new Error('Выбери машину из инвентаря');
    }

    if (
      stakeType === 'virts' &&
      (!Number.isSafeInteger(stakeAmount) || stakeAmount <= 0)
    ) {
      throw new Error('Укажи правильную сумму ставки');
    }

    if (targetItemId && targetItemId.length > 100) {
      throw new Error('Неверная целевая машина');
    }

    if (
      desiredChance !== null &&
      (!Number.isInteger(desiredChance) ||
       desiredChance < 5 ||
       desiredChance > 90)
    ) {
      throw new Error('Шанс должен быть от 5 до 90');
    }

    if (!targetItemId && desiredChance === null) {
      throw new Error('Выбери машину или желаемый шанс');
    }

    const { data, error } = await db.rpc('perform_upgrade_v2', {
      p_telegram_id: user.id,
      p_stake_type: stakeType,
      p_inventory_id: inventoryId,
      p_stake_amount: stakeAmount,
      p_target_item_id: targetItemId,
      p_desired_chance: desiredChance
    });

    if (error) throw error;

    res.json(data);
  } catch (e) {
    sendError(res, e, 'Не удалось выполнить апгрейд');
  }
});

// Данные админ-панели
app.post('/api/admin/data', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const [items, orders, withdrawals, inventory] = await Promise.all([
      db.from('item_catalog').select('*').order('name'),
      db.from('orders').select('*').order('id', { ascending: false }).limit(100),
      db.from('withdrawal_requests').select('*')
        .order('created_at', { ascending: false }).limit(100),
      db.from('inventory')
        .select('*,item_catalog(name,price)')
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
// Сохранение машины в каталоге
app.post('/api/admin/save-item', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const id = String(req.body.id || '').trim();
    const name = String(req.body.name || '').trim();
    const imageUrl = String(req.body.image_url || '').trim();
    const price = Number(req.body.price);

    if (!id || !name) throw new Error('Заполни ID и название');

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
        price,
        sell_price: 0,
        stars_price: 1,
        upgrade_chance: 0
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

    const { error } = await db
      .from('inventory')
      .insert({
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

// Покупка пакета виртов за Telegram Stars
app.post('/api/create-order', async (req, res) => {
  try {
    const user = getUser(req);
    const amount = Number(req.body.amount);
    const nickname = String(req.body.gameNickname || '').trim();
    const bankAccount = String(req.body.gameBankAccount || '').trim();

    if (!CURRENCY_PACKAGES.includes(amount)) {
      throw new Error('Выбери доступный пакет');
    }

    if (!nickname || !bankAccount) {
      throw new Error('Заполни игровой ник и игровой банковский счёт');
    }

    const stars = calculateStars(amount);

    const { data: order, error } = await db
      .from('orders')
      .insert({
        telegram_user_id: String(user.id),
        amount,
        game_nickname: nickname,
        game_bank_account: bankAccount,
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

// Успешная оплата пакета виртов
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
      .eq('status', 'pending')
      .single();

    if (findError || !order) {
      throw new Error('Заказ не найден');
    }

    if (
      payment.currency !== 'XTR' ||
      Number(payment.total_amount) !== calculateStars(Number(order.amount))
    ) {
      throw new Error('Сумма платежа не совпадает');
    }

    const { data: updated, error: updateError } = await db
      .from('orders')
      .update({
        status: 'paid',
        telegram_payment_charge_id: payment.telegram_payment_charge_id
      })
      .eq('id', orderId)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();

    if (updateError) throw updateError;
    if (!updated) throw new Error('Заказ уже обработан');

    await bot.sendMessage(
      msg.chat.id,
      '✅ Оплата прошла! Заказ отправлен администратору на обработку.'
    );

    await bot.sendMessage(
      ADMIN_ID,
      `💰 Оплачен заказ\nИгрок: ${msg.from.id}\nСумма: ${formatNumber(order.amount)} виртов\nНик: ${order.game_nickname}\nИгровой счёт: ${order.game_bank_account}\nЗаказ: ${orderId}`
    );
  } catch (e) {
    console.error('Payment processing error:', e.message);

    await bot.sendMessage(
      msg.chat.id,
      'Оплата получена, но возникла ошибка обработки. Обратись в поддержку.'
    );

    await bot.sendMessage(
      ADMIN_ID,
      `⚠️ Ошибка обработки оплаты\nИгрок: ${msg.from.id}\nОшибка: ${e.message}`
    );
  }
});

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'TRUE STORE' });
});

const PORT = process.env.PORT || 3000;
// LOW ROULETTE API
app.post('/api/roulette/low/spin', async (req, res) => {
  try {
    const user = getUser(req);

    if (!user) {
      return res.status(401).json({
        ok: false,
        error: 'Необходима авторизация'
      });
    }

    const { data, error } = await supabase.rpc(
      'spin_low_roulette',
      {
        p_telegram_id: Number(user.id)
      }
    );

    if (error) {
      console.error('LOW ROULETTE ERROR:', error);

      return res.status(400).json({
        ok: false,
        error: 'Не удалось запустить рулетку'
      });
    }

    return res.json(data);

  } catch (error) {
    console.error(error);

    return res.status(500).json({
      ok: false,
      error: 'Внутренняя ошибка сервера'
    });
  }
});
app.listen(PORT, () => {
  console.log(`TRUE STORE запущен на порту ${PORT}`);
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled rejection:', error);
});
