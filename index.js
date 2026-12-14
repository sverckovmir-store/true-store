

const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json());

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

const PACKAGES = {
  50000: { rub: '2,75', stars: 2 },
  100000: { rub: '5,50', stars: 3 },
  200000: { rub: '11', stars: 7 },
  300000: { rub: '16,50', stars: 10 },
  500000: { rub: '27,50', stars: 17 },
  1000000: { rub: '55', stars: 33 }
};

app.use(express.static(path.join(__dirname, 'public')));

// Проверка подлинности Telegram
function getTelegramUser(initData) {
  if (!initData) throw new Error('Нет данных Telegram');

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const authDate = Number(params.get('auth_date'));

  if (!hash || !authDate ||
      Date.now() / 1000 - authDate > 86400 ||
      authDate > Date.now() / 1000 + 60) {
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
  if (!user.id) throw new Error('Пользователь не найден');

  return user;
}

// Запуск магазина
bot.onText(/\/start/, async (msg) => {
  await bot.sendMessage(
    msg.chat.id,
    '🖤 Добро пожаловать в TRUE STORE!\n\nМагазин игровой валюты BLACK RUSSIA.',
    { reply_markup: { remove_keyboard: true } }
  );

  await bot.sendMessage(msg.chat.id, 'Открывай магазин:', {
    reply_markup: {
      inline_keyboard: [[
        { text: '🛍 Открыть магазин', web_app: { url: WEB_APP_URL } }
      ]]
    }
  });
});

// Создание заказа и отправка счёта Stars
app.post('/api/create-order', async (req, res) => {
  let orderId;

  try {
    const user = getTelegramUser(req.body.initData);
    const packageAmount = Number(req.body.packageAmount);
    const gameNickname = String(req.body.gameNickname || '').trim();
    const gameBankAccount = String(req.body.gameBankAccount || '').trim();
    const pack = PACKAGES[packageAmount];

    if (!pack) {
      return res.status(400).json({ error: 'Такого пакета нет' });
    }

    if (!gameNickname || gameNickname.length > 50) {
      return res.status(400).json({
        error: 'Введи игровой никнейм (до 50 символов)'
      });
    }

    if (!gameBankAccount || gameBankAccount.length > 100) {
      return res.status(400).json({
        error: 'Введи игровой банковский счёт'
      });
    }

    const { data, error } = await db
      .from('orders')
      .insert({
        telegram_user_id: String(user.id),
        package_amount: packageAmount,
        stars_price: pack.stars,
        game_nickname: gameNickname,
        game_bank_account: gameBankAccount,
        status: 'pending'
      })
      .select()
      .single();

    if (error) throw error;
    orderId = data.id;

    await bot.sendInvoice(
      user.id,
      'TRUE STORE — ' + packageAmount.toLocaleString('ru-RU') + ' виртов',
      'Покупка игровой валюты BLACK RUSSIA',
      `ts_order_${data.id}_${user.id}`,
      '',
      'XTR',
      [{
        label: packageAmount.toLocaleString('ru-RU') + ' виртов',
        amount: pack.stars
      }]
    );

    res.json({
      ok: true,
      orderId: data.id,
      stars: pack.stars
    });

  } catch (error) {
    console.error('Create order:', error.message);

    if (orderId) {
      await db.from('orders')
        .update({ status: 'cancelled' })
        .eq('id', orderId)
        .eq('status', 'pending');
    }

    res.status(400).json({
      error: 'Не удалось создать счёт. Попробуй ещё раз.'
    });
  }
});

// Поддержка
app.post('/api/support', async (req, res) => {
  try {
    const user = getTelegramUser(req.body.initData);
    const message = String(req.body.message || '').trim();

    if (!message || message.length > 2000) {
      return res.status(400).json({ error: 'Проверь текст сообщения' });
    }

    const { data, error } = await db
      .from('support_messages')
      .insert({
        telegram_user_id: String(user.id),
        username: user.username || null,
        message
      })
      .select()
      .single();

    if (error) throw error;

    const sent = await bot.sendMessage(
      ADMIN_ID,
      '💬 НОВОЕ ОБРАЩЕНИЕ TRUE STORE\n\n' +
      'Пользователь: ' + (user.username || user.first_name || 'без имени') +
      '\nID: ' + user.id + '\n\n' + message
    );

    await db.from('support_messages')
      .update({ admin_message_id: sent.message_id })
      .eq('id', data.id);

    res.json({ ok: true });
  } catch (error) {
    console.error('Support:', error.message);
    res.status(400).json({ error: 'Не удалось отправить обращение' });
  }
});

// Заказы пользователя
app.post('/api/orders', async (req, res) => {
  try {
    const user = getTelegramUser(req.body.initData);

    const { data, error } = await db
      .from('orders')
      .select('id, package_amount, stars_price, status, created_at')
      .eq('telegram_user_id', String(user.id))
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ orders: data });

  } catch (error) {
    console.error('Orders:', error.message);
    res.status(400).json({ error: 'Не удалось загрузить заказы' });
  }
});

// Ответ администратора на обращение через Reply
bot.on('message', async (msg) => {
  if (String(msg.from.id) !== ADMIN_ID ||
      !msg.reply_to_message || !msg.text) return;

  try {
    const { data } = await db
      .from('support_messages')
      .select('telegram_user_id')
      .eq('admin_message_id', msg.reply_to_message.message_id)
      .maybeSingle();

    if (!data) return;

    await bot.sendMessage(
      data.telegram_user_id,
      '💬 Ответ поддержки TRUE STORE:\n\n' + msg.text
    );

    await bot.sendMessage(ADMIN_ID, '✅ Ответ отправлен покупателю.');

  } catch (error) {
    console.error('Reply:', error.message);
  }
});

// Проверка перед оплатой
bot.on('pre_checkout_query', async (query) => {
  try {
    const match = /^ts_order_(\d+)_(\d+)$/.exec(query.invoice_payload);

    if (!match || match[2] !== String(query.from.id) ||
        query.currency !== 'XTR') {
      throw new Error('Заказ не найден');
    }

    const { data, error } = await db
      .from('orders')
      .select('id, stars_price, status')
      .eq('id', Number(match[1]))
      .eq('telegram_user_id', String(query.from.id))
      .single();

    if (error || !data || data.status !== 'pending' ||
        data.stars_price !== query.total_amount) {
      throw new Error('Заказ не прошёл проверку');
    }

    await bot.answerPreCheckoutQuery(query.id, true);

  } catch (error) {
    console.error('Pre-checkout:', error.message);
    await bot.answerPreCheckoutQuery(
      query.id,
      false,
      'Не удалось проверить заказ. Напишите в поддержку.'
    );
  }
});

// Успешная оплата
bot.on('message', async (msg) => {
  const payment = msg.successful_payment;
  if (!payment) return;

  try {
    const match = /^ts_order_(\d+)_(\d+)$/.exec(payment.invoice_payload);

    if (!match || match[2] !== String(msg.from.id) ||
        payment.currency !== 'XTR') return;

    const { data, error } = await db
      .from('orders')
      .update({
        status: 'paid',
        telegram_payment_charge_id: payment.telegram_payment_charge_id
      })
      .eq('id', Number(match[1]))
      .eq('telegram_user_id', String(msg.from.id))
      .eq('status', 'pending')
      .eq('stars_price', payment.total_amount)
      .select()
      .single();

    if (error || !data) throw error || new Error('Заказ не найден');

    await bot.sendMessage(
      msg.chat.id,
      '✅ Оплата получена! Заказ №' + data.id +
      '\nКоличество: ' + data.package_amount.toLocaleString('ru-RU') +
      ' виртов.\nСкоро с тобой свяжется TRUE STORE.'
    );

    await bot.sendMessage(
      ADMIN_ID,
      '💰 НОВАЯ ОПЛАТА TRUE STORE' +
      '\nЗаказ №' + data.id +
      '\nПользователь Telegram: ' + msg.from.id +
      '\nИгровой никнейм: ' + data.game_nickname +
      '\nИгровой банковский счёт: ' + data.game_bank_account +
      '\nКоличество: ' + data.package_amount.toLocaleString('ru-RU') +
      '\nОплачено: ' + data.stars_price + ' ⭐'
    );

  } catch (error) {
    console.error('Payment:', error.message);
  }
});

app.get('/health', (req, res) => res.send('TRUE STORE is running!'));

app.listen(process.env.PORT || 3000, () => {
  console.log('TRUE STORE запущен');
});
