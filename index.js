
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const path = require('path');

const app = express();
app.use(express.json());

const token = process.env.BOT_TOKEN;
const adminId = Number(process.env.ADMIN_ID);
const webAppUrl = 'https://true-store.onrender.com';

if (!token) throw new Error('Не задан BOT_TOKEN в Render');
if (!adminId) throw new Error('Не задан ADMIN_ID в Render');

const bot = new TelegramBot(token, { polling: true });
const supportReplies = new Map();

app.use(express.static(path.join(__dirname, 'public')));

// Убираем старую клавиатуру и показываем магазин
bot.onText(/\/start/, async (msg) => {
  await bot.sendMessage(msg.chat.id, '🖤 Старая клавиатура удалена.', {
    reply_markup: { remove_keyboard: true }
  });

  await bot.sendMessage(
    msg.chat.id,
    '🔥 TRUE STORE\n\n' +
    'Добро пожаловать!\n\n' +
    '🖤 Магазин игровой валюты BLACK RUSSIA.\n\n' +
    'Выбирай нужное количество и оформляй заказ в магазине.',
    {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🛍 Открыть магазин', web_app: { url: webAppUrl } }],
          [{ text: '📖 Как купить?', callback_data: 'how_to_buy' }]
        ]
      }
    }
  );
});

// Инструкция
bot.on('callback_query', async (query) => {
  if (query.data === 'how_to_buy') {
    await bot.answerCallbackQuery(query.id);
    await bot.sendMessage(
      query.message.chat.id,
      '📖 КАК КУПИТЬ?\n\n' +
      '1. Открой магазин.\n' +
      '2. Выбери количество.\n' +
      '3. Проверь стоимость.\n' +
      '4. Следуй инструкциям оформления заказа.\n\n' +
      '💬 Если нужна помощь — открой раздел «Поддержка» в магазине.'
    );
  }
});

// Поддержка: пересылаем сообщения администратора
app.post('/api/support', async (req, res) => {
  const { message, userId, username } = req.body || {};

  if (!message || !userId || typeof message !== 'string') {
    return res.status(400).json({ error: 'Некорректное сообщение' });
  }

  if (message.length > 2000) {
    return res.status(400).json({ error: 'Сообщение слишком длинное' });
  }

  try {
    const sent = await bot.sendMessage(
      adminId,
      '💬 НОВОЕ ОБРАЩЕНИЕ В TRUE STORE\n\n' +
      'Пользователь: ' + String(username || 'без username') + '\n' +
      'ID: ' + String(userId) + '\n\n' +
      message
    );

    supportReplies.set(sent.message_id, String(userId));
    return res.json({ ok: true });
  } catch (error) {
    console.error('Ошибка поддержки:', error.message);
    return res.status(500).json({ error: 'Не удалось отправить сообщение' });
  }
});

// Ответ администратора через Reply на сообщение обращения
bot.on('message', async (msg) => {
  if (String(msg.from.id) !== String(adminId)) return;
  if (!msg.reply_to_message || !msg.text) return;

  const userId = supportReplies.get(msg.reply_to_message.message_id);
  if (!userId) return;

  try {
    await bot.sendMessage(
      userId,
      '💬 Ответ поддержки TRUE STORE:\n\n' + msg.text
    );
    await bot.sendMessage(adminId, '✅ Ответ отправлен покупателю.');
  } catch (error) {
    await bot.sendMessage(adminId, '❌ Не удалось отправить ответ: ' + error.message);
  }
});

app.get('/health', (req, res) => {
  res.send('TRUE STORE is running!');
});

app.listen(process.env.PORT || 3000, () => {
  console.log('TRUE STORE запущен');
});
