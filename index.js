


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

const PACKAGES = {
  50000: { rub: '2,75', stars: 2 },
  100000: { rub: '5,50', stars: 3 },
  200000: { rub: '11', stars: 7 },
  300000: { rub: '16,50', stars: 10 },
  500000: { rub: '27,50', stars: 17 },
  1000000: { rub: '55', stars: 33 }
};

app.use(express.static(path.join(__dirname, 'public')));

// --------------------------------------------------
// TELEGRAM AUTHENTICATION
// --------------------------------------------------

function getTelegramUser(initData) {
  if (!initData) throw new Error('Нет данных Telegram');

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  const authDate = Number(params.get('auth_date'));

  if (
    !hash ||
    !authDate ||
    Date.now() / 1000 - authDate > 86400 ||
    authDate > Date.now() / 1000 + 60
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

function sendError(res, error, message) {
  console.error(message, error?.message || error);
  return res.status(400).json({ error: message });
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('ru-RU');
}

// --------------------------------------------------
// START BOT
// --------------------------------------------------

bot.onText(/\/start/, async (msg) => {
  await bot.sendMessage(
    msg.chat.id,
    '🖤 Добро пожаловать в TRUE STORE!\n\nМагазин игровой валюты BLACK RUSSIA.',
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

// --------------------------------------------------
// OLD STORE: CREATE ORDER
// --------------------------------------------------

app.post('/api/create-order', async (req, res) => {
  let orderId;

  try {
    const user = getUser(req);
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

    return res.json({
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

    return res.status(400).json({
      error: 'Не удалось создать счёт. Попробуй ещё раз.'
    });
  }
});

// --------------------------------------------------
// SUPPORT
// --------------------------------------------------

app.post('/api/support', async (req, res) => {
  try {
    const user = getUser(req);
    const message = String(req.body.message || '').trim();

    if (!message || message.length > 2000) {
      return res.status(400).json({
        error: 'Проверь текст сообщения'
      });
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

    return res.json({ ok: true });

  } catch (error) {
    return sendError(res, error, 'Не удалось отправить обращение');
  }
});

// --------------------------------------------------
// USER ORDERS
// --------------------------------------------------

app.post('/api/orders', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db
      .from('orders')
      .select('id, package_amount, stars_price, status, created_at')
      .eq('telegram_user_id', String(user.id))
      .order('created_at', { ascending: false });

    if (error) throw error;

    return res.json({ orders: data || [] });

  } catch (error) {
    return sendError(res, error, 'Не удалось загрузить заказы');
  }
});

// --------------------------------------------------
// INVENTORY AND BALANCE
// --------------------------------------------------

app.post('/api/inventory', async (req, res) => {
  try {
    const user = getUser(req);
    const telegramId = Number(user.id);

    const [inventoryResult, balanceResult] = await Promise.all([
      db
        .from('inventory')
        .select(`
          id,
          item_id,
          created_at,
          item_catalog (
            id,
            name,
            sell_price,
            image_url
          )
        `)
        .eq('telegram_id', telegramId)
        .order('created_at', { ascending: false }),

      db
        .from('balances')
        .select('available, frozen')
        .eq('telegram_id', telegramId)
        .maybeSingle()
    ]);

    if (inventoryResult.error) throw inventoryResult.error;
    if (balanceResult.error) throw balanceResult.error;

    const inventory = (inventoryResult.data || [])
      .filter(item => item.item_catalog)
      .map(item => ({
        id: item.id,
        item_id: item.item_id,
        name: item.item_catalog.name,
        sell_price: Number(item.item_catalog.sell_price),
        image_url: item.item_catalog.image_url || null,
        created_at: item.created_at
      }));

    const balance = balanceResult.data || {
      available: 0,
      frozen: 0
    };

    return res.json({
      ok: true,
      inventory,
      balance: {
        available: Number(balance.available || 0),
        frozen: Number(balance.frozen || 0)
      }
    });

  } catch (error) {
    return sendError(res, error, 'Не удалось загрузить инвентарь');
  }
});

// --------------------------------------------------
// SELL INVENTORY ITEM
// --------------------------------------------------

app.post('/api/sell-item', async (req, res) => {
  try {
    const user = getUser(req);
    const inventoryId = String(req.body.inventoryId || '');

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(inventoryId)) {
      return res.status(400).json({ error: 'Неверный предмет' });
    }

    const { data, error } = await db.rpc('sell_inventory_item', {
      p_telegram_id: Number(user.id),
      p_inventory_id: inventoryId
    });

    if (error) throw error;

    const { data: balance, error: balanceError } = await db
      .from('balances')
      .select('available, frozen')
      .eq('telegram_id', Number(user.id))
      .maybeSingle();

    if (balanceError) throw balanceError;

    return res.json({
      ok: true,
      result: data,
      balance: {
        available: Number(balance?.available || 0),
        frozen: Number(balance?.frozen || 0)
      }
    });

  } catch (error) {
    return sendError(res, error, 'Не удалось продать предмет');
  }
});

// --------------------------------------------------
// CREATE WITHDRAWAL REQUEST
// --------------------------------------------------

app.post('/api/create-withdrawal', async (req, res) => {
  try {
    const user = getUser(req);

    const amount = Number(req.body.amount);
    const gameNickname = String(req.body.gameNickname || '').trim();
    const gameBankAccount = String(req.body.gameBankAccount || '').trim();
    const gameServer = String(req.body.gameServer || '').trim();

    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0
    ) {
      return res.status(400).json({
        error: 'Введи корректную сумму виртов'
      });
    }

    if (!gameNickname || gameNickname.length > 50) {
      return res.status(400).json({
        error: 'Проверь игровой никнейм'
      });
    }

    if (!gameBankAccount || gameBankAccount.length > 100) {
      return res.status(400).json({
        error: 'Проверь игровой банковский счёт'
      });
    }

    if (!gameServer || gameServer.length > 80) {
      return res.status(400).json({
        error: 'Укажи игровой сервер'
      });
    }

    const { data, error } = await db.rpc('create_withdrawal', {
      p_telegram_id: Number(user.id),
      p_amount: amount,
      p_game_nickname: gameNickname,
      p_game_bank_account: gameBankAccount,
      p_game_server: gameServer
    });

    if (error) throw error;

    const requestId = data?.id || data?.request_id;

    if (!requestId) {
      throw new Error('Функция не вернула номер заявки');
    }

    const adminText =
      '💸 НОВАЯ ЗАЯВКА НА ВЫВОД\n\n' +
      'Заявка: ' + requestId +
      '\nИгрок Telegram ID: ' + user.id +
      '\nНикнейм: ' + gameNickname +
      '\nИгровой счёт: ' + gameBankAccount +
      '\nСервер: ' + gameServer +
      '\nСумма: ' + formatNumber(amount) + ' вирт\n\n' +
      'После перевода в игре нажми «Выполнено».';

    try {
      await bot.sendMessage(ADMIN_ID, adminText, {
        reply_markup: {
          inline_keyboard: [[
            {
              text: '✅ Выполнено',
              callback_data: 'wd:completed:' + requestId
            },
            {
              text: '❌ Отклонить',
              callback_data: 'wd:rejected:' + requestId
            }
          ]]
        }
      });
    } catch (notifyError) {
      console.error('Admin notification:', notifyError.message);
    }

    return res.json({
      ok: true,
      request: data
    });

  } catch (error) {
    return sendError(res, error, 'Не удалось создать заявку');
  }
});

// --------------------------------------------------
// USER WITHDRAWAL HISTORY
// --------------------------------------------------

app.post('/api/withdrawals', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db
      .from('withdrawal_requests')
      .select('id, amount, game_nickname, game_bank_account, game_server, status, created_at')
      .eq('telegram_id', Number(user.id))
      .order('created_at', { ascending: false });

    if (error) throw error;

    return res.json({ withdrawals: data || [] });

  } catch (error) {
    return sendError(res, error, 'Не удалось загрузить заявки');
  }
});

// --------------------------------------------------
// ADMIN WITHDRAWAL BUTTONS
// --------------------------------------------------

bot.on('callback_query', async (query) => {
  const callback = String(query.data || '');

  if (!callback.startsWith('wd:')) return;

  if (String(query.from.id) !== ADMIN_ID) {
    await bot.answerCallbackQuery(query.id, {
      text: '⛔ Нет доступа',
      show_alert: true
    });
    return;
  }

  const match = /^wd:(completed|rejected):([0-9a-f-]{36})$/i.exec(callback);

  if (!match) {
    await bot.answerCallbackQuery(query.id, {
      text: 'Неверная заявка',
      show_alert: true
    });
    return;
  }

  const action = match[1];
  const requestId = match[2];

  try {
    const { error } = await db.rpc('decide_withdrawal', {
      p_request_id: requestId,
      p_action: action
    });

    if (error) throw error;

    const { data: request, error: requestError } = await db
      .from('withdrawal_requests')
      .select('telegram_id, amount')
      .eq('id', requestId)
      .single();

    if (requestError) throw requestError;

    const completed = action === 'completed';

    await bot.answerCallbackQuery(query.id, {
      text: completed ? 'Заявка выполнена' : 'Заявка отклонена'
    });

    const oldText = query.message?.text || 'Заявка';
    const newText = oldText +
      (completed
        ? '\n\n✅ ЗАЯВКА ВЫПОЛНЕНА'
        : '\n\n❌ ЗАЯВКА ОТКЛОНЕНА');

    await bot.editMessageText(newText, {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      reply_markup: { inline_keyboard: [] }
    });

    await bot.sendMessage(
      request.telegram_id,
      completed
        ? '✅ Твоя заявка выполнена. ' +
          formatNumber(request.amount) + ' вирт списано с замороженного баланса.'
        : '❌ Твоя заявка отклонена. ' +
          formatNumber(request.amount) + ' вирт возвращено на доступный баланс.'
    );

  } catch (error) {
    console.error('Withdrawal decision:', error.message);

    await bot.answerCallbackQuery(query.id, {
      text: 'Не удалось обработать заявку. Возможно, она уже обработана.',
      show_alert: true
    });
  }
});

// --------------------------------------------------
// ADMIN REPLIES TO SUPPORT MESSAGES
// --------------------------------------------------

bot.on('message', async (msg) => {
  if (
    String(msg.from.id) !== ADMIN_ID ||
    !msg.reply_to_message ||
    !msg.text
  ) return;

  try {
    const { data, error } = await db
      .from('support_messages')
      .select('telegram_user_id')
      .eq('admin_message_id', msg.reply_to_message.message_id)
      .maybeSingle();

    if (error) throw error;
    if (!data) return;

    await bot.sendMessage(
      data.telegram_user_id,
      '💬 Ответ поддержки TRUE STORE:\n\n' + msg.text
    );

    await bot.sendMessage(ADMIN_ID, '✅ Ответ отправлен покупателю.');

  } catch (error) {
    console.error('Support reply:', error.message);
  }
});

// --------------------------------------------------
// TELEGRAM STARS PAYMENT CHECK
// --------------------------------------------------

bot.on('pre_checkout_query', async (query) => {
  try {
    const match = /^ts_order_(\d+)_(\d+)$/.exec(query.invoice_payload);

    if (
      !match ||
      match[2] !== String(query.from.id) ||
      query.currency !== 'XTR'
    ) {
      throw new Error('Заказ не найден');
    }

    const { data, error } = await db
      .from('orders')
      .select('id, stars_price, status')
      .eq('id', Number(match[1]))
      .eq('telegram_user_id', String(query.from.id))
      .single();

    if (
      error ||
      !data ||
      data.status !== 'pending' ||
      data.stars_price !== query.total_amount
    ) {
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

// --------------------------------------------------
// SUCCESSFUL PAYMENT
// --------------------------------------------------

bot.on('message', async (msg) => {
  const payment = msg.successful_payment;
  if (!payment) return;

  try {
    const match = /^ts_order_(\d+)_(\d+)$/.exec(payment.invoice_payload);

    if (
      !match ||
      match[2] !== String(msg.from.id) ||
      payment.currency !== 'XTR'
    ) return;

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

    if (error || !data) {
      throw error || new Error('Заказ не найден');
    }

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

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get('/health', (req, res) => {
  res.send('TRUE STORE is running!');
});

app.listen(process.env.PORT || 3000, () => {
  console.log('TRUE STORE запущен');
});
