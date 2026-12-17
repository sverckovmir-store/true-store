
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json({ limit: '100kb' }));

for (const key of [
  'BOT_TOKEN',
  'ADMIN_ID',
  'SUPABASE_URL',
  'SUPABASE_SECRET_KEY'
]) {
  if (!process.env[key]) {
    console.error(`Не задана переменная: ${key}`);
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
  const pack = CURRENCY_PACKAGES.find(
    item => item.amount === Number(amount)
  );
  return pack ? pack.stars : null;
}

function sendError(res, message, status = 400) {
  return res.status(status).json({ ok: false, error: message });
}

function formatNumber(number) {
  return Number(number || 0).toLocaleString('ru-RU');
}

function getTelegramUser(initData) {
  if (!initData || typeof initData !== 'string') return null;

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;

    params.delete('hash');

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join('\n');

    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(BOT_TOKEN)
      .digest();

    const calculatedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    if (calculatedHash !== hash) return null;

    const authDate = Number(params.get('auth_date'));
    const now = Math.floor(Date.now() / 1000);

    if (!authDate || now - authDate > 86400 || authDate > now + 60) {
      return null;
    }

    const userData = params.get('user');
    if (!userData) return null;

    const user = JSON.parse(userData);
    return user.id ? user : null;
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

bot.onText(/\/start/, async (msg) => {
  try {
    await bot.sendMessage(
      msg.chat.id,
      '🖤 TRUE STORE\n\n' +
      'Покупай вирты для BLACK RUSSIA за Telegram Stars.\n' +
      'После оплаты администратор передаст вирты на сервере.\n' +
      'Статус заказа можно отслеживать в магазине.',
      {
        reply_markup: {
          inline_keyboard: [[
            {
              text: '🛍 Открыть TRUE STORE',
              web_app: { url: WEB_APP_URL }
            }
          ]]
        }
      }
    );
  } catch (error) {
    console.error('Ошибка /start:', error.message);
  }
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'TRUE STORE' });
});

// БАЛАНС: сумма оплаченных, но ещё не закрытых заказов.
app.post('/api/balance', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const { data, error } = await db
    .from('orders')
    .select('amount')
    .eq('telegram_user_id', String(user.id))
    .eq('order_type', 'currency')
    .eq('status', 'paid')
    .eq('fulfillment_status', 'waiting');

  if (error) {
    console.error('Ошибка баланса:', error.message);
    return sendError(res, 'Не удалось загрузить баланс.', 500);
  }

  const available = (data || []).reduce(
    (sum, order) => sum + Number(order.amount || 0),
    0
  );

  res.json({
    ok: true,
    available,
    frozen: 0
  });
});

app.post('/api/create-order', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const amount = Number(req.body?.amount);
  const stars = calculateStars(amount);

  const nickname = String(req.body?.gameNickname || '').trim();
  const server = String(req.body?.gameServer || '').trim();
  const bankAccount = String(req.body?.gameBankAccount || '').trim();

  if (!stars) {
    return sendError(res, 'Такого пакета нет в магазине.');
  }

  if (!nickname || !server || !bankAccount) {
    return sendError(res, 'Заполни все данные персонажа.');
  }

  if (
    nickname.length > 50 ||
    server.length > 60 ||
    bankAccount.length > 40
  ) {
    return sendError(res, 'Проверь длину введённых данных.');
  }

  const { data: order, error } = await db
    .from('orders')
    .insert({
      telegram_user_id: String(user.id),
      amount,
      package_amount: amount,
      stars_price: stars,
      game_nickname: nickname,
      game_server: server,
      game_bank_account: bankAccount,
      order_type: 'currency',
      status: 'pending',
      fulfillment_status: 'waiting'
    })
    .select('id')
    .single();

  if (error || !order) {
    console.error('Ошибка создания заказа:', error?.message);
    return sendError(res, 'Не удалось создать заказ.', 500);
  }

  try {
    await bot.sendInvoice(
      user.id,
      `Покупка ${formatNumber(amount)} виртов`,
      `TRUE STORE — ${formatNumber(amount)} виртов для BLACK RUSSIA.`,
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

app.post('/api/orders', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const { data, error } = await db
    .from('orders')
    .select(
      'id, amount, stars_price, status, fulfillment_status, created_at, game_nickname, game_server, game_bank_account'
    )
    .eq('telegram_user_id', String(user.id))
    .eq('order_type', 'currency')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    console.error('Ошибка заказов:', error.message);
    return sendError(res, 'Не удалось загрузить заказы.', 500);
  }

  res.json({ ok: true, orders: data || [] });
});

app.post('/api/support', async (req, res) => {
  const user = getUser(req);
  if (!user) return sendError(res, 'Не удалось проверить Telegram.');

  const message = String(req.body?.message || '').trim();

  if (!message) return sendError(res, 'Напиши сообщение.');
  if (message.length > 1000) {
    return sendError(res, 'Максимум 1000 символов.');
  }

  const username = user.username ? `@${user.username}` : 'не указан';
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ');

  try {
    await bot.sendMessage(
      ADMIN_ID,
      '📩 Обращение TRUE STORE\n\n' +
      `Пользователь: ${name || 'не указано'}\n` +
      `Username: ${username}\n` +
      `Telegram ID: ${user.id}\n\n` +
      `Сообщение:\n${message}`
    );

    res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка поддержки:', error.message);
    return sendError(res, 'Не удалось отправить сообщение.', 500);
  }
});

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

app.post('/api/admin/close-order', async (req, res) => {
  const user = getUser(req);

  if (!user || !requireAdmin(user)) {
    return sendError(res, 'Нет доступа.', 403);
  }

  const orderId = Number(req.body?.orderId);

  if (!Number.isSafeInteger(orderId) || orderId <= 0) {
    return sendError(res, 'Некорректный номер заказа.');
  }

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
      console.error('Не удалось уведомить покупателя:', error.message);
    }
  }

  res.json({ ok: true });
});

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

<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="theme-color" content="#090909">
<title>TRUE STORE</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
:root{--red:#f12635;--bg:#090909;--panel:#171212;--muted:#a09595}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;background:radial-gradient(ellipse at 50% -10%,#380b12,transparent 55%),var(--bg);color:#fff;font-family:Arial,sans-serif;padding-bottom:90px}
.app{max-width:620px;margin:auto;padding:17px 15px}
.top{display:flex;justify-content:space-between;align-items:center;margin-bottom:18px}
.brand{font-size:25px;font-weight:1000;letter-spacing:1px}
.brand span{color:var(--red)}
.subtitle{font-size:9px;color:var(--muted);letter-spacing:1px;margin-top:4px}
.balance{padding:9px 11px;background:#1a1313;border:1px solid #542027;border-radius:12px;text-align:right}
.balance small{display:block;color:var(--muted);font-size:9px;margin-bottom:4px}
.balance strong{font-size:13px}
.hero{padding:22px 18px;border:1px solid #b51c2b;border-radius:17px;background:radial-gradient(circle at 85% 50%,#70121f,transparent 40%),linear-gradient(120deg,#29090e,#120d0e);position:relative;overflow:hidden}
.hero:after{content:"👑";position:absolute;right:17px;top:35px;font-size:70px}
.hero-label{color:#ff9da5;font-size:10px;letter-spacing:2px;font-weight:bold}
.hero h1{font-size:27px;line-height:1.1;margin:13px 0 7px;position:relative;z-index:1}
.hero p{font-size:12px;color:#d7bfc0;max-width:75%;position:relative;z-index:1}
.hero-price{font-size:18px;font-weight:bold;margin-top:15px;position:relative;z-index:1}
.hero-price span,.price span{color:#ff4654}
.trust{display:flex;justify-content:space-around;margin:13px 0 22px;padding:12px 3px;background:#ffffff08;border:1px solid #ffffff12;border-radius:12px;font-size:10px;color:#c9bebe}
.heading{display:flex;justify-content:space-between;align-items:center;margin-bottom:13px}
.heading h2{font-size:19px;margin:0}
.heading small{color:var(--muted);font-size:10px}
.products{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px}
.product{padding:14px 12px;border:1px solid #57202a;border-radius:14px;background:linear-gradient(145deg,#211717,#100e0e)}
.product.featured{border-color:#e52c3c;box-shadow:0 0 15px #f1263520}
.art{height:68px;display:grid;place-items:center;font-size:44px;background:radial-gradient(circle,#ed223022,transparent 70%);border-radius:10px;margin-bottom:8px}
.product h3{margin:0 0 5px;font-size:17px}
.desc{min-height:26px;color:var(--muted);font-size:10px}
.price{font-size:17px;font-weight:bold;margin:12px 0}
.buy,.send{width:100%;min-height:40px;border:1px solid #ff4654;border-radius:9px;color:white;background:linear-gradient(#ed2636,#a90d1b);font-weight:bold;font-size:12px}
button:disabled{opacity:.55}
.note{text-align:center;color:#817777;font-size:10px;line-height:1.5;margin:16px 3px}
.page{display:none}.page.active{display:block}
.panel{padding:16px;border:1px solid #57202a;border-radius:14px;background:var(--panel)}
.panel h2{margin:0 0 8px;font-size:20px}
.muted{color:var(--muted);font-size:12px;line-height:1.5}
.order{padding:13px 0;border-bottom:1px solid #ffffff12}
.order:last-child{border:0}
.order-top{display:flex;justify-content:space-between;gap:8px;font-size:12px;font-weight:bold}
.order-info{font-size:11px;color:var(--muted);line-height:1.8;margin-top:7px;overflow-wrap:anywhere}
.status{color:#ffbd55}.status.closed{color:#55df91}
.status.waiting{color:#ffbd55}
.field-label{display:block;margin:15px 0 7px;font-size:12px;font-weight:bold}
.text-input,.support-input{display:block;width:100%;padding:12px;border:1px solid #57202a;border-radius:10px;background:#0d0b0b;color:white;outline:none;font-size:13px}
.support-input{min-height:120px;resize:vertical}
.send{margin-top:12px}
.empty{text-align:center;padding:22px 5px;color:var(--muted);font-size:12px}
.close-order{width:100%;padding:11px;margin-top:10px;border:1px solid #38c77a;border-radius:9px;background:#126b3b;color:white;font-weight:bold}
.bottom-nav{position:fixed;z-index:10;bottom:0;left:50%;transform:translateX(-50%);width:100%;max-width:620px;display:flex;padding:9px 5px calc(9px + env(safe-area-inset-bottom));background:#0d0b0bf5;border-top:1px solid #57202a}
.nav-button{flex:1;border:0;background:none;color:#918686;font-size:10px;font-weight:bold;padding:6px 1px}
.nav-button.active{color:#ff4654}
.nav-icon{display:block;font-size:19px;margin-bottom:4px}
.toast{position:fixed;z-index:30;bottom:90px;left:50%;transform:translate(-50%,12px);opacity:0;pointer-events:none;width:calc(100% - 35px);max-width:450px;padding:13px;border:1px solid #57202a;border-radius:10px;background:#211516;text-align:center;font-size:12px;transition:.2s}
.toast.show{opacity:1;transform:translate(-50%,0)}
.modal{position:fixed;z-index:25;inset:0;display:none;align-items:center;justify-content:center;padding:15px;background:#000d}
.modal.open{display:flex}
.modal-card{width:100%;max-width:440px;max-height:90vh;overflow:auto;padding:19px;border:1px solid #b51c2b;border-radius:16px;background:#171111}
.modal-card h2{margin:0 0 8px}
.modal-price{color:#ff5360;font-weight:bold;margin:12px 0}
.modal-actions{display:flex;gap:9px;margin-top:15px}
.modal-actions button{flex:1;min-height:42px;border-radius:9px;font-weight:bold;font-size:12px}
.cancel{background:#292020;color:white;border:1px solid #514040}
@media(min-width:520px){.products{grid-template-columns:repeat(3,minmax(0,1fr))}}
</style>
</head>
<body>
<main class="app">
<header class="top">
  <div><div class="brand">TRUE <span>STORE</span></div><div class="subtitle">ПРОДАЖА ВИРТОВ ДЛЯ BLACK RUSSIA</div></div>
  <div class="balance"><small>МОЙ БАЛАНС</small><strong id="balanceValue">Загрузка...</strong></div>
</header>

<section class="page active" id="shopPage">
  <div class="hero">
    <div class="hero-label">TRUE STORE • BLACK RUSSIA</div>
    <h1>ТВОИ ВИРТЫ<br>ЗДЕСЬ</h1>
    <p>Выбирай пакет и оплачивай через Telegram Stars</p>
    <div class="hero-price">1 000 000 <span>виртов • 33 ⭐</span></div>
  </div>
  <div class="trust"><span>⚡ Быстро</span><span>⭐ Оплата Stars</span><span>💬 Поддержка</span></div>
  <div class="heading"><h2>🛒 Магазин</h2><small>Выбери пакет</small></div>
  <div class="products">
    <article class="product"><div class="art">🪙</div><h3>50 000</h3><div class="desc">50 тысяч игровых виртов</div><div class="price">2 <span>⭐</span></div><button class="buy" onclick="openPurchase(50000,2)">КУПИТЬ</button></article>
    <article class="product"><div class="art">💰</div><h3>100 000</h3><div class="desc">100 тысяч игровых виртов</div><div class="price">4 <span>⭐</span></div><button class="buy" onclick="openPurchase(100000,4)">КУПИТЬ</button></article>
    <article class="product"><div class="art">🪙</div><h3>200 000</h3><div class="desc">200 тысяч игровых виртов</div><div class="price">7 <span>⭐</span></div><button class="buy" onclick="openPurchase(200000,7)">КУПИТЬ</button></article>
    <article class="product"><div class="art">💵</div><h3>300 000</h3><div class="desc">300 тысяч игровых виртов</div><div class="price">10 <span>⭐</span></div><button class="buy" onclick="openPurchase(300000,10)">КУПИТЬ</button></article>
    <article class="product featured"><div class="art">💰</div><h3>500 000</h3><div class="desc">500 тысяч игровых виртов</div><div class="price">17 <span>⭐</span></div><button class="buy" onclick="openPurchase(500000,17)">КУПИТЬ</button></article>
    <article class="product featured"><div class="art">👑</div><h3>1 000 000</h3><div class="desc">Один миллион игровых виртов</div><div class="price">33 <span>⭐</span></div><button class="buy" onclick="openPurchase(1000000,33)">КУПИТЬ</button></article>
  </div>
  <p class="note">Перед оплатой укажи данные персонажа. После оплаты администратор передаст вирты на сервере.</p>
</section>

<section class="page" id="ordersPage">
  <div class="panel"><h2>📦 Мои заказы</h2><p class="muted">Здесь можно отслеживать выдачу покупок.</p><div id="ordersList"><div class="empty">Загрузка...</div></div></div>
</section>

<section class="page" id="supportPage">
  <div class="panel"><h2>💬 Поддержка</h2><p class="muted">Напиши нам, если возник вопрос по оплате или заказу.</p>
    <label class="field-label" for="supportMessage">Твоё сообщение</label>
    <textarea class="support-input" id="supportMessage" maxlength="1000" placeholder="Опиши свой вопрос..."></textarea>
    <button class="send" id="supportButton" onclick="sendSupport()">ОТПРАВИТЬ СООБЩЕНИЕ</button>
  </div>
</section>

<section class="page" id="adminPage">
  <div class="panel"><h2>👑 Заказы магазина</h2><p class="muted">Передай вирты покупателю и подтверди выдачу.</p><div id="adminOrders"><div class="empty">Загрузка...</div></div></div>
</section>
</main>

<div class="modal" id="purchaseModal">
  <div class="modal-card">
    <h2>🛒 Оформление заказа</h2>
    <p class="muted">Проверь данные персонажа. По ним администратор найдёт тебя в игре.</p>
    <div class="modal-price" id="purchasePrice"></div>
    <form id="purchaseForm">
      <label class="field-label" for="gameNickname">Ник персонажа</label>
      <input class="text-input" id="gameNickname" maxlength="50" placeholder="Введи игровой ник" required>
      <label class="field-label" for="gameServer">Сервер BLACK RUSSIA</label>
      <input class="text-input" id="gameServer" maxlength="60" placeholder="Например: Южный" required>
      <label class="field-label" for="gameBankAccount">Номер банковского счёта</label>
      <input class="text-input" id="gameBankAccount" maxlength="40" placeholder="Номер счёта персонажа" required>
      <div class="modal-actions">
        <button class="cancel" type="button" onclick="closePurchase()">ОТМЕНА</button>
        <button class="buy" id="purchaseSubmit" type="submit">ПЕРЕЙТИ К ОПЛАТЕ</button>
      </div>
    </form>
  </div>
</div>

<nav class="bottom-nav">
  <button class="nav-button active" onclick="switchPage('shopPage',this)"><span class="nav-icon">🛍</span>Магазин</button>
  <button class="nav-button" onclick="switchPage('ordersPage',this)"><span class="nav-icon">📦</span>Мои заказы</button>
  <button class="nav-button" onclick="switchPage('supportPage',this)"><span class="nav-icon">💬</span>Поддержка</button>
  <button class="nav-button" id="adminNav" style="display:none" onclick="switchPage('adminPage',this)"><span class="nav-icon">👑</span>Админ</button>
</nav>

<div class="toast" id="toast"></div>

<script>
const tg = window.Telegram?.WebApp;
const initData = tg?.initData || '';
const telegramUser = tg?.initDataUnsafe?.user || null;
const ADMIN_ID = '9070524391';

let selectedAmount = 0;
let selectedStars = 0;

if (tg) {
  tg.ready();
  tg.expand();
  tg.setHeaderColor('#090909');
  tg.setBackgroundColor('#090909');
}

function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3000);
}

async function api(url, body = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, initData })
  });

  let data;
  try {
    data = await response.json();
  } catch (_) {
    throw new Error('Сервер вернул некорректный ответ.');
  }

  if (!response.ok || data.ok === false) {
    throw new Error(data.error || 'Произошла ошибка.');
  }

  return data;
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('ru-RU');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[char]);
}

function switchPage(pageId, button) {
  document.querySelectorAll('.page').forEach(page => {
    page.classList.remove('active');
  });

  document.getElementById(pageId)?.classList.add('active');

  document.querySelectorAll('.nav-button').forEach(item => {
    item.classList.remove('active');
  });

  if (button) button.classList.add('active');

  if (pageId === 'ordersPage') loadOrders();
  if (pageId === 'adminPage') loadAdminOrders();

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function loadBalance() {
  const element = document.getElementById('balanceValue');

  try {
    const data = await api('/api/balance');
    element.textContent = formatNumber(data.available) + ' вирт.';
  } catch (_) {
    element.textContent = 'Недоступен';
  }
}

function openPurchase(amount, stars) {
  if (!initData) {
    showToast('Открой магазин через Telegram-бота.');
    return;
  }

  selectedAmount = amount;
  selectedStars = stars;

  document.getElementById('purchasePrice').textContent =
    `${formatNumber(amount)} виртов • ${stars} ⭐`;

  document.getElementById('purchaseModal').classList.add('open');
}

function closePurchase() {
  document.getElementById('purchaseModal').classList.remove('open');
}

document.getElementById('purchaseForm').addEventListener('submit', async event => {
  event.preventDefault();

  const button = document.getElementById('purchaseSubmit');

  const gameNickname = document.getElementById('gameNickname').value.trim();
  const gameServer = document.getElementById('gameServer').value.trim();
  const gameBankAccount = document.getElementById('gameBankAccount').value.trim();

  if (!gameNickname || !gameServer || !gameBankAccount) {
    showToast('Заполни все три поля.');
    return;
  }

  button.disabled = true;
  button.textContent = 'СОЗДАНИЕ ЗАКАЗА...';

  try {
    const data = await api('/api/create-order', {
      amount: selectedAmount,
      gameNickname,
      gameServer,
      gameBankAccount
    });

    closePurchase();
    showToast(data.message || 'Счёт отправлен в Telegram.');

    if (tg) tg.close();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'ПЕРЕЙТИ К ОПЛАТЕ';
  }
});

function statusInfo(order) {
  if (order.status === 'cancelled') {
    return { text: 'ОТМЕНЁН', className: '' };
  }

  if (order.status !== 'paid') {
    return { text: 'ОЖИДАЕТ ОПЛАТЫ', className: '' };
  }

  if (order.fulfillment_status === 'closed') {
    return { text: 'ЗАКРЫТО', className: 'closed' };
  }

  return {
    text: 'ДЕНЬГИ СКОРО НАЧИСЛЯТСЯ',
    className: 'waiting'
  };
}

function formatDate(value) {
  if (!value) return 'Дата не указана';

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Дата не указана';

  return date.toLocaleString('ru-RU');
}

function renderOrders(orders, targetId, adminMode = false) {
  const target = document.getElementById(targetId);

  if (!orders || orders.length === 0) {
    target.innerHTML = '<div class="empty">Заказов пока нет.</div>';
    return;
  }

  target.innerHTML = orders.map(order => {
    const status = statusInfo(order);

    const customerInfo = `
      <br>👤 Ник: ${escapeHtml(order.game_nickname || 'не указан')}
      <br>🌐 Сервер: ${escapeHtml(order.game_server || 'не указан')}
      <br>🏦 Банковский счёт: ${escapeHtml(order.game_bank_account || 'не указан')}
    `;

    const adminInfo = adminMode
      ? `<br>🆔 Telegram ID: ${escapeHtml(order.telegram_user_id)}`
      : '';

    const closeButton =
      adminMode &&
      order.status === 'paid' &&
      order.fulfillment_status !== 'closed'
        ? `<button class="close-order" onclick="closeOrder(${Number(order.id)},this)">✓ ПОДТВЕРДИТЬ ВЫДАЧУ</button>`
        : '';

    return `
      <div class="order">
        <div class="order-top">
          <span>Заказ №${Number(order.id)}</span>
          <span class="status ${status.className}">${status.text}</span>
        </div>
        <div class="order-info">
          💰 ${formatNumber(order.amount)} виртов
          <br>⭐ ${formatNumber(order.stars_price)} Stars
          <br>📅 ${formatDate(order.created_at)}
          ${customerInfo}
          ${adminInfo}
        </div>
        ${closeButton}
      </div>
    `;
  }).join('');
}

async function loadOrders() {
  const target = document.getElementById('ordersList');
  target.innerHTML = '<div class="empty">Загружаем заказы...</div>';

  try {
    const data = await api('/api/orders');
    renderOrders(data.orders, 'ordersList');
  } catch (error) {
    target.innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
  }
}

async function loadAdminOrders() {
  const target = document.getElementById('adminOrders');
  target.innerHTML = '<div class="empty">Загружаем заказы...</div>';

  try {
    const data = await api('/api/admin/data');
    renderOrders(data.orders, 'adminOrders', true);
  } catch (error) {
    target.innerHTML = `<div class="empty">${escapeHtml(error.message)}</div>`;
  }
}

async function closeOrder(orderId, button) {
  if (!confirm(`Ты действительно передал вирты по заказу №${orderId}?`)) {
    return;
  }

  button.disabled = true;
  button.textContent = 'ПОДТВЕРЖДЕНИЕ...';

  try {
    await api('/api/admin/close-order', { orderId });
    showToast('Заказ закрыт. Покупатель получит уведомление.');
    await loadAdminOrders();
  } catch (error) {
    showToast(error.message);
    button.disabled = false;
    button.textContent = '✓ ПОДТВЕРДИТЬ ВЫДАЧУ';
  }
}

async function sendSupport() {
  const field = document.getElementById('supportMessage');
  const button = document.getElementById('supportButton');
  const message = field.value.trim();

  if (!message) {
    showToast('Сначала напиши сообщение.');
    return;
  }

  button.disabled = true;
  button.textContent = 'ОТПРАВКА...';

  try {
    await api('/api/support', { message });
    field.value = '';
    showToast('Сообщение отправлено!');
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'ОТПРАВИТЬ СООБЩЕНИЕ';
  }
}

if (telegramUser && String(telegramUser.id) === ADMIN_ID) {
  document.getElementById('adminNav').style.display = 'block';
}

loadBalance();
setInterval(loadBalance, 10000);
</script>
</body>
</html>
