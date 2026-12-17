const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const path = require('path');

const app = express();
app.use(express.json({ limit: '100kb' }));

const requiredEnv = [
  'BOT_TOKEN',
  'ADMIN_ID',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY'
];

for (const key of requiredEnv) {
  if (!process.env[key]) {
    console.error(`Не задана переменная окружения: ${key}`);
    process.exit(1);
  }
}

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = String(process.env.ADMIN_ID);
const WEB_APP_URL = 'https://true-store.onrender.com';

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

const db = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

const CURRENCY_PACKAGES = [
  { amount: 50000, stars: 2 },
  { amount: 100000, stars: 4 },
  { amount: 200000, stars: 7 },
  { amount: 300000, stars: 10 },
  { amount: 500000, stars: 17 },
  { amount: 1000000, stars: 33 }
];

function calculateStars(amount) {
  const item = CURRENCY_PACKAGES.find(
    pack => pack.amount === Number(amount)
  );

  return item ? item.stars : null;
}

function sendError(res, message, status = 400) {
  return res.status(status).json({
    ok: false,
    error: message
  });
}

function getTelegramUser(initData) {
  if (!initData || typeof initData !== 'string') {
    return null;
  }

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');

    if (!hash) return null;

    params.delete('hash');

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join('\n');

    const secretKey = require('crypto')
      .createHmac('sha256', 'WebAppData')
      .update(BOT_TOKEN)
      .digest();

    const calculatedHash = require('crypto')
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    if (calculatedHash !== hash) {
      return null;
    }

    const authDate = Number(params.get('auth_date'));
    const now = Math.floor(Date.now() / 1000);

    if (!authDate || now - authDate > 86400 || authDate > now + 60) {
      return null;
    }

    const userData = params.get('user');
    if (!userData) return null;

    const user = JSON.parse(userData);

    if (!user.id) return null;

    return user;
  } catch (error) {
    console.error('Ошибка проверки Telegram:', error.message);
    return null;
  }
}

function getUser(req) {
  return getTelegramUser(req.body?.initData);
}

function requireAdmin(user) {
  return Boolean(user && String(user.id) === ADMIN_ID);
}

function formatNumber(number) {
  return Number(number).toLocaleString('ru-RU');
}

bot.onText(/\/start/, async (msg) => {
  const text =
    '🖤 TRUE STORE\n\n' +
    'Добро пожаловать в TRUE STORE!\n\n' +
    '💰 Покупай вирты для BLACK RUSSIA за Telegram Stars.\n' +
    '⚡ Автоматическое зачисление после успешной оплаты.\n' +
    '📦 Выбирай подходящий пакет в магазине.\n\n' +
    'Нажми кнопку ниже, чтобы открыть магазин.';

  try {
    await bot.sendMessage(msg.chat.id, text, {
      reply_markup: {
        inline_keyboard: [[
          {
            text: '🛍 Открыть TRUE STORE',
            web_app: { url: WEB_APP_URL }
          }
        ]]
      }
    });
  } catch (error) {
    console.error('Ошибка отправки /start:', error.message);
  }
});

app.use(express.static(path.join(__dirname, 'public')));

// Проверка работы сервера
app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'TRUE STORE' });
});

// Баланс пользователя
app.post('/api/balance', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const { data, error } = await db
    .from('balances')
    .select('available, frozen')
    .eq('telegram_id', String(user.id))
    .maybeSingle();

  if (error) {
    console.error('Ошибка баланса:', error.message);
    return sendError(res, 'Не удалось загрузить баланс.', 500);
  }

  res.json({
    ok: true,
    available: Number(data?.available || 0),
    frozen: Number(data?.frozen || 0)
  });
});

// Создание заказа на покупку виртов
app.post('/api/create-order', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const amount = Number(req.body?.amount);
  const stars = calculateStars(amount);

  if (!stars) {
    return sendError(res, 'Такого пакета нет в магазине.');
  }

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

  if (error || !order) {
    console.error('Ошибка создания заказа:', error?.message);
    return sendError(res, 'Не удалось создать заказ. Попробуй позже.', 500);
  }

  try {
    await bot.sendInvoice(
      user.id,
      `Покупка ${formatNumber(amount)} виртов`,
      `Пакет TRUE STORE: ${formatNumber(amount)} виртов для BLACK RUSSIA.`,
      `ts_order_${order.id}_${user.id}`,
      '',
      'XTR',
      [{ label: `${formatNumber(amount)} виртов`, amount: stars }]
    );

    res.json({
      ok: true,
      orderId: order.id,
      message: 'Счёт отправлен в Telegram.'
    });
  } catch (error) {
    console.error('Ошибка отправки счёта:', error.message);

    await db
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', order.id);

    return sendError(res, 'Не удалось отправить счёт в Telegram.', 500);
  }
});

// История заказов пользователя
app.post('/api/orders', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const { data, error } = await db
    .from('orders')
    .select('id, amount, stars_price, status, created_at')
    .eq('telegram_user_id', String(user.id))
    .eq('order_type', 'currency')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    console.error('Ошибка истории заказов:', error.message);
    return sendError(res, 'Не удалось загрузить заказы.', 500);
  }

  res.json({ ok: true, orders: data || [] });
});

// Обращение в поддержку
app.post('/api/support', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const message = String(req.body?.message || '').trim();

  if (!message) {
    return sendError(res, 'Напиши сообщение перед отправкой.');
  }

  if (message.length > 1000) {
    return sendError(res, 'Сообщение слишком длинное. Максимум 1000 символов.');
  }

  const username = user.username ? `@${user.username}` : 'не указан';
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');

  try {
    await bot.sendMessage(
      ADMIN_ID,
      '📩 Новое обращение TRUE STORE\n\n' +
      `👤 Пользователь: ${name || 'не указано'}\n` +
      `🔗 Username: ${username}\n` +
      `🆔 Telegram ID: ${user.id}\n\n` +
      `💬 Сообщение:\n${message}`
    );

    res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка отправки обращения:', error.message);
    return sendError(res, 'Не удалось отправить сообщение. Попробуй позже.', 500);
  }
});
// Данные заказов для администратора
app.post('/api/admin/data', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const { data, error } = await db
    .from('orders')
    .select('id, telegram_user_id, amount, stars_price, status, created_at')
    .eq('order_type', 'currency')
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    console.error('Ошибка загрузки заказов администратора:', error.message);
    return sendError(res, 'Не удалось загрузить заказы.', 500);
  }

  res.json({ ok: true, orders: data || [] });
});

// Проверка платежа перед оплатой
bot.on('pre_checkout_query', async (query) => {
  try {
    const match = String(query.invoice_payload || '')
      .match(/^ts_order_(\d+)_(\d+)$/);

    if (!match) {
      return bot.answerPreCheckoutQuery(
        query.id,
        false,
        { error_message: 'Некорректный заказ.' }
      );
    }

    const orderId = Number(match[1]);
    const telegramId = String(match[2]);

    if (telegramId !== String(query.from.id)) {
      return bot.answerPreCheckoutQuery(
        query.id,
        false,
        { error_message: 'Этот заказ создан не для вашего аккаунта.' }
      );
    }

    const { data: order, error } = await db
      .from('orders')
      .select('id, telegram_user_id, amount, stars_price, status, order_type')
      .eq('id', orderId)
      .maybeSingle();

    if (error || !order) {
      return bot.answerPreCheckoutQuery(
        query.id,
        false,
        { error_message: 'Заказ не найден.' }
      );
    }

    const expectedStars = calculateStars(order.amount);

    if (
      String(order.telegram_user_id) !== telegramId ||
      order.order_type !== 'currency' ||
      order.status !== 'pending' ||
      !expectedStars ||
      Number(order.stars_price) !== expectedStars ||
      query.currency !== 'XTR' ||
      Number(query.total_amount) !== expectedStars
    ) {
      return bot.answerPreCheckoutQuery(
        query.id,
        false,
        { error_message: 'Не удалось подтвердить оплату. Создайте новый заказ.' }
      );
    }

    await bot.answerPreCheckoutQuery(query.id, true);
  } catch (error) {
    console.error('Ошибка pre-checkout:', error.message);

    try {
      await bot.answerPreCheckoutQuery(
        query.id,
        false,
        { error_message: 'Временная ошибка. Попробуйте позже.' }
      );
    } catch (_) {}
  }
});

// Обработка успешной оплаты Stars
bot.on('message', async (msg) => {
  const payment = msg.successful_payment;
  if (!payment) return;

  try {
    const match = String(payment.invoice_payload || '')
      .match(/^ts_order_(\d+)_(\d+)$/);

    if (!match) {
      console.error('Получен платёж с неизвестным payload.');
      return;
    }

    const orderId = Number(match[1]);
    const telegramId = String(match[2]);

    if (telegramId !== String(msg.from.id)) {
      console.error('ID пользователя в платеже не совпадает.');
      return;
    }

    const { data: order, error: orderError } = await db
      .from('orders')
      .select('id, telegram_user_id, amount, stars_price, status, order_type')
      .eq('id', orderId)
      .maybeSingle();

    if (orderError || !order) {
      console.error('Оплаченный заказ не найден:', orderError?.message);
      return;
    }

    const expectedStars = calculateStars(order.amount);

    if (
      String(order.telegram_user_id) !== telegramId ||
      order.order_type !== 'currency' ||
      !expectedStars ||
      Number(order.stars_price) !== expectedStars ||
      payment.currency !== 'XTR' ||
      Number(payment.total_amount) !== expectedStars
    ) {
      console.error('Проверка успешного платежа не пройдена.');
      return;
    }

    const { data: result, error: rpcError } = await db.rpc(
      'process_stars_order',
      {
        p_order_id: orderId,
        p_telegram_id: Number(telegramId),
        p_charge_id: payment.telegram_payment_charge_id
      }
    );

    if (rpcError) {
      console.error('Ошибка зачисления Stars-заказа:', rpcError.message);

      await bot.sendMessage(
        msg.chat.id,
        'Оплата получена, но возникла ошибка автоматического зачисления. Обратись в поддержку и укажи номер заказа: ' +
        orderId
      );

      return;
    }

    if (!result?.ok) {
      console.error('RPC не подтвердил зачисление:', result);

      await bot.sendMessage(
        msg.chat.id,
        'Не удалось подтвердить зачисление. Обратись в поддержку и укажи номер заказа: ' +
        orderId
      );

      return;
    }

    if (result.already_paid) {
      await bot.sendMessage(
        msg.chat.id,
        `Заказ №${orderId} уже был обработан. Повторного зачисления не требуется.`
      );

      return;
    }

    await bot.sendMessage(
      msg.chat.id,
      '✅ Оплата прошла успешно!\n\n' +
      `💰 Зачислено: ${formatNumber(result.credited || order.amount)} виртов\n` +
      `📦 Заказ: №${orderId}\n\n` +
      'Спасибо за покупку в TRUE STORE! 🖤'
    );

    await bot.sendMessage(
      ADMIN_ID,
      '✅ Новая покупка TRUE STORE\n\n' +
      `👤 Telegram ID: ${telegramId}\n` +
      `💰 Сумма: ${formatNumber(order.amount)} виртов\n` +
      `⭐ Оплата: ${expectedStars} Stars\n` +
      `📦 Заказ: №${orderId}`
    );
  } catch (error) {
    console.error('Ошибка обработки успешной оплаты:', error.message);
  }
});

bot.on('polling_error', (error) => {
  console.error('Ошибка Telegram polling:', error.message);
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`TRUE STORE запущен на порту ${PORT}`);
});
// Админка: список оплаченных и остальных заказов
app.post('/api/admin/data', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const { data, error } = await db
    .from('orders')
    .select(
      'id, telegram_user_id, amount, stars_price, status, fulfillment_status, created_at, game_nickname, game_server, game_bank_account'
    )
    .eq('order_type', 'currency')
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    console.error('Ошибка админ-заказов:', error.message);
    return sendError(res, 'Не удалось загрузить заказы.', 500);
  }

  res.json({ ok: true, orders: data || [] });
});

// Подтверждение фактической выдачи виртов администратором
app.post('/api/admin/close-order', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const orderId = Number(req.body?.orderId);

  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    return sendError(res, 'Некорректный номер заказа.');
  }

  // Закрыть можно только оплаченный заказ, который ещё ожидает выдачи.
  // Условное обновление не позволяет закрыть его повторно.
  const { data, error } = await db
    .from('orders')
    .update({ fulfillment_status: 'closed' })
    .eq('id', orderId)
    .eq('order_type', 'currency')
    .eq('status', 'paid')
    .eq('fulfillment_status', 'waiting')
    .select('id')
    .maybeSingle();

  if (error) {
    console.error('Ошибка закрытия заказа:', error.message);
    return sendError(res, 'Не удалось подтвердить выдачу.', 500);
  }

  if (!data) {
    return sendError(
      res,
      'Заказ не найден, ещё не оплачен или уже закрыт.'
    );
  }

  // Уведомляем покупателя
  const { data: order, error: readError } = await db
    .from('orders')
    .select('telegram_user_id, amount')
    .eq('id', orderId)
    .maybeSingle();

  if (!readError && order?.telegram_user_id) {
    try {
      await bot.sendMessage(
        Number(order.telegram_user_id),
        '✅ Твой заказ закрыт!\n\n' +
        `📦 Заказ №${orderId}\n` +
        `💰 ${formatNumber(order.amount)} виртов\n\n` +
        'Администратор подтвердил выдачу. Спасибо за покупку в TRUE STORE! 🖤'
      );
    } catch (error) {
      // Статус уже закрыт. Ошибка уведомления не отменяет закрытие.
      console.error('Не удалось уведомить покупателя:', error.message);
    }
  }

  res.json({ ok: true });
});

// Проверка оплаты перед подтверждением Telegram
bot.on('pre_checkout_query', async (query) => {
  try {
    const match = String(query.invoice_payload || '')
      .match(/^ts_order_(\d+)_(\d+)$/);

    if (!match) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Некорректный заказ.'
      });
    }

    const orderId = Number(match[1]);
    const telegramId = String(match[2]);

    if (telegramId !== String(query.from.id)) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Заказ создан для другого аккаунта.'
      });
    }

    const { data: order, error } = await db
      .from('orders')
      .select('id, telegram_user_id, amount, stars_price, status, order_type')
      .eq('id', orderId)
      .maybeSingle();

    const expectedStars = order ? calculateStars(order.amount) : null;

    if (
      error ||
      !order ||
      String(order.telegram_user_id) !== telegramId ||
      order.order_type !== 'currency' ||
      order.status !== 'pending' ||
      !expectedStars ||
      Number(order.stars_price) !== expectedStars ||
      query.currency !== 'XTR' ||
      Number(query.total_amount) !== expectedStars
    ) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Не удалось подтвердить заказ. Создай новый.'
      });
    }

    await bot.answerPreCheckoutQuery(query.id, true);
  } catch (error) {
    console.error('Ошибка pre-checkout:', error.message);

    try {
      await bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Временная ошибка. Попробуй позже.'
      });
    } catch (_) {}
  }
});

// Автоматическое зачисление после успешной оплаты Stars
bot.on('message', async (msg) => {
  const payment = msg.successful_payment;
  if (!payment) return;

  try {
    const match = String(payment.invoice_payload || '')
      .match(/^ts_order_(\d+)_(\d+)$/);

    if (!match) {
      console.error('Неизвестный payload успешного платежа.');
      return;
    }

    const orderId = Number(match[1]);
    const telegramId = String(match[2]);

    if (telegramId !== String(msg.from.id)) {
      console.error('ID пользователя платежа не совпадает.');
      return;
    }

    const { data: order, error } = await db
      .from('orders')
      .select('id, telegram_user_id, amount, stars_price, status, order_type')
      .eq('id', orderId)
      .maybeSingle();

    const expectedStars = order ? calculateStars(order.amount) : null;

    if (
      error ||
      !order ||
      String(order.telegram_user_id) !== telegramId ||
      order.order_type !== 'currency' ||
      !expectedStars ||
      Number(order.stars_price) !== expectedStars ||
      payment.currency !== 'XTR' ||
      Number(payment.total_amount) !== expectedStars
    ) {
      console.error('Проверка успешного платежа не пройдена.');
      return;
    }

    const { data: result, error: rpcError } = await db.rpc(
      'process_stars_order',
      {
        p_order_id: orderId,
        p_telegram_id: Number(telegramId),
        p_charge_id: payment.telegram_payment_charge_id
      }
    );

    if (rpcError) {
      console.error('Ошибка зачисления:', rpcError.message);

      await bot.sendMessage(
        msg.chat.id,
        `Оплата получена, но возникла ошибка обработки. Обратись в поддержку. Заказ №${orderId}.`
      );
      return;
    }

    if (!result?.ok) {
      console.error('RPC не подтвердил зачисление:', result);

      await bot.sendMessage(
        msg.chat.id,
        `Не удалось подтвердить зачисление. Обратись в поддержку. Заказ №${orderId}.`
      );
      return;
    }

    if (result.already_paid) {
      await bot.sendMessage(
        msg.chat.id,
        `Заказ №${orderId} уже обработан. Повторного зачисления не требуется.`
      );
      return;
    }

    await bot.sendMessage(
      msg.chat.id,
      '✅ Оплата прошла успешно!\n\n' +
      `📦 Заказ №${orderId}\n` +
      `💰 ${formatNumber(result.credited || order.amount)} виртов\n\n` +
      '⏳ Деньги скоро начислятся. Ожидай выдачи от администратора.\n' +
      'Статус можно посмотреть в разделе «Мои заказы».'
    );

    const { data: details } = await db
      .from('orders')
      .select('game_nickname, game_server, game_bank_account')
      .eq('id', orderId)
      .maybeSingle();

    await bot.sendMessage(
      ADMIN_ID,
      '🛒 НОВЫЙ ОПЛАЧЕННЫЙ ЗАКАЗ TRUE STORE\n\n' +
      `📦 Заказ: №${orderId}\n` +
      `🆔 Telegram ID: ${telegramId}\n` +
      `💰 Сумма: ${formatNumber(order.amount)} виртов\n` +
      `⭐ Оплата: ${expectedStars} Stars\n\n` +
      `👤 Ник: ${details?.game_nickname || 'не указан'}\n` +
      `🌐 Сервер: ${details?.game_server || 'не указан'}\n` +
      `🏦 Банковский счёт: ${details?.game_bank_account || 'не указан'}\n\n` +
      'Передай вирты покупателю, затем подтверди выдачу в админке сайта.'
    );
  } catch (error) {
    console.error('Ошибка обработки оплаты:', error.message);
  }
});

bot.on('polling_error', (error) => {
  console.error('Telegram polling:', error.message);
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`TRUE STORE запущен на порту ${PORT}`);
});

