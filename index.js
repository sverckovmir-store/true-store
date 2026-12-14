
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json());

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
const db = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);

const ADMIN_ID = String(process.env.ADMIN_ID);
const WEB_APP_URL = 'https://true-store.onrender.com';

if (!process.env.BOT_TOKEN || !ADMIN_ID ||
    !process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
  throw new Error('Проверь переменные окружения Render');
}

app.use(express.static(path.join(__dirname, 'public')));

// Проверка подлинности пользователя Telegram
function getTelegramUser(initData) {
  if (!initData) throw new Error('Нет данных Telegram');

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const authDate = Number(params.get('auth_date'));

  if (!hash || !authDate ||
      Date.now() / 1000 - authDate > 86400) {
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

// Магазин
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

// Поддержка: сообщение из Mini App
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

// Список заказов пользователя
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

// Ответ администратора: ответь Reply на сообщение обращения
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

// Проверка оплаты Telegram Stars перед подтверждением
bot.on('pre_checkout_query', async (query) => {
  try {
    const match = /^ts_order_(\d+)_(\d+)$/.exec(query.invoice_payload);
    if (!match || match[2] !== String(query.from.id)) {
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
  } catch {
    await bot.answerPreCheckoutQuery(
      query.id, false, 'Не удалось проверить заказ. Напишите в поддержку.'
    );
  }
});

// Запись успешной оплаты
bot.on('message', async (msg) => {
  const payment = msg.successful_payment;
  if (!payment) return;

  try {
    const match = /^ts_order_(\d+)_(\d+)$/.exec(payment.invoice_payload);
    if (!match || match[2] !== String(msg.from.id)) return;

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
      '\nСкоро с тобой свяжется TRUE STORE.'
    );

    await bot.sendMessage(
      ADMIN_ID,
      '💰 НОВАЯ ОПЛАТА\nЗаказ №' + data.id +
      '\nПользователь: ' + msg.from.id +
      '\nКоличество: ' + data.package_amount
    );
  } catch (error) {
    console.error('Payment:', error.message);
  }
});

app.get('/health', (req, res) => res.send('TRUE STORE is running!'));

app.listen(process.env.PORT || 3000, () => {
  console.log('TRUE STORE запущен');
});
