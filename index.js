
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');

const app = express();
const token = process.env.BOT_TOKEN;

if (!token) {
  throw new Error('Не задан BOT_TOKEN в Render');
}

const bot = new TelegramBot(token, { polling: true });
const waitingForAmount = new Set();

bot.onText(/\/start/, (msg) => {
  waitingForAmount.delete(msg.chat.id);

  bot.sendMessage(
    msg.chat.id,
    '🔥 Добро пожаловать в TRUE STORE!',
    {
      reply_markup: {
        keyboard: [
          ['🛒 Каталог', '📦 Мои заказы'],
          ['💬 Поддержка']
        ],
        resize_keyboard: true
      }
    }
  );
});

bot.on('message', (msg) => {
  if (!msg.text || msg.text.startsWith('/')) return;

  const id = msg.chat.id;
  const text = msg.text.trim();

  if (text === '🛒 Каталог') {
    waitingForAmount.add(id);

    return bot.sendMessage(
      id,
      '🛒 КАТАЛОГ TRUE STORE\n\n' +
      '💰 Введи количество виртов.\n\n' +
      '⚠️ ВАЖНО: пиши только цифрами, БЕЗ точек и пробелов!\n\n' +
      'Примеры:\n' +
      '100000\n' +
      '500000\n' +
      '1000000'
    );
  }

  if (text === '📦 Мои заказы') {
    return bot.sendMessage(
      id,
      '📦 Здесь будут отображаться твои оплаченные заказы.\n' +
      'Оформление заказов пока не подключено.'
    );
  }

  if (text === '💬 Поддержка') {
    return bot.sendMessage(
      id,
      '💬 Поддержка TRUE STORE пока настраивается.'
    );
  }

  if (waitingForAmount.has(id)) {
    if (!/^\d+$/.test(text)) {
      return bot.sendMessage(
        id,
        '⚠️ Вводи только цифры, без точек и пробелов.\nНапример: 100000'
      );
    }

    const amount = Number(text);

    if (
      !Number.isSafeInteger(amount) ||
      amount < 100000 ||
      amount > 1000000 ||
      amount % 100000 !== 0
    ) {
      return bot.sendMessage(
        id,
        '❌ Минимум 100000, максимум 1000000 виртов.\n' +
        'Количество должно быть кратно 100000.'
      );
    }

    const price = amount === 1000000
      ? 45
      : (amount / 100000) * 4;

    waitingForAmount.delete(id);

    return bot.sendMessage(
      id,
      '🛒 ТВОЙ ЗАКАЗ\n\n' +
      '💰 Количество виртов: ' +
      amount.toLocaleString('ru-RU') +
      '\n⭐ Цена: ' + price + ' Stars\n\n' +
      'Оплата пока не подключена. Это предварительный расчёт.'
    );
  }
});

app.get('/', (req, res) => {
  res.send('TRUE STORE is running!');
});

app.listen(process.env.PORT || 3000);

