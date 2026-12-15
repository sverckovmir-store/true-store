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

app.post('/api/catalog', async (req, res) => {
  try {
    getUser(req);

    const { data, error } = await db
      .from('item_catalog')
      .select('id,name,sell_price,image_url,stars_price,upgrade_chance')
      .order('stars_price', { ascending: true });

    if (error) throw error;

    res.json({ items: data || [] });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить магазин');
  }
});

app.post('/api/create-item-order', async (req, res) => {
  try {
    const user = getUser(req);
    const itemId = String(req.body.itemId || '');

    if (!itemId) throw new Error('Не выбран предмет');

    const { data: item, error: itemError } = await db
      .from('item_catalog')
      .select('id,name,stars_price')
      .eq('id', itemId)
      .single();

    if (itemError || !item) {
      throw new Error('Предмет не найден');
    }

    // Администратор получает предмет бесплатно.
    // Каждая покупка добавляет отдельный экземпляр в инвентарь.
    if (String(user.id) === ADMIN_ID) {
      const { error: inventoryError } = await db
        .from('inventory')
        .insert({
          telegram_id: user.id,
          item_id: item.id
        });

      if (inventoryError) throw inventoryError;

      return res.json({
        ok: true,
        admin_free: true,
        message: 'Предмет бесплатно добавлен в инвентарь'
      });
    }

    // Для обычных игроков создаётся заказ за Telegram Stars.
    const { data: order, error: orderError } = await db
      .from('orders')
      .insert({
        telegram_user_id: String(user.id),
        order_type: 'item',
        item_id: item.id,
        status: 'pending'
      })
      .select('id')
      .single();

    if (orderError) throw orderError;

    await bot.sendInvoice(
      user.id,
      `BLACKGRADER: ${item.name}`,
      `Покупка предмета ${item.name}`,
      `ts_item_${order.id}_${user.id}`,
      '',
      'XTR',
      [{ label: item.name, amount: item.stars_price }]
    );

    res.json({ ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось создать заказ');
  }
});

app.post('/api/inventory', async (req, res) => {
  try {
    const user = getUser(req);

    const { data, error } = await db
      .from('inventory')
      .select('id,item_id,created_at,item_catalog(id,name,sell_price,image_url,stars_price,upgrade_chance)')
      .eq('telegram_id', user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    res.json({ items: data || [] });
  } catch (e) {
    sendError(res, e, 'Не удалось загрузить инвентарь');
  }
});

app.post('/api/sell-item', async (req, res) => {
  try {
    const user = getUser(req);
    const inventoryId = String(req.body.inventoryId || '');

    if (!validUuid(inventoryId)) {
      throw new Error('Неверный предмет');
    }

    const { data, error } = await db.rpc('sell_inventory_item', {
      p_telegram_id: user.id,
      p_inventory_id: inventoryId
    });

    if (error) throw error;

    res.json(data || { ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось продать предмет');
  }
});

app.post('/api/upgrade', async (req, res) => {
  try {
    const user = getUser(req);
    const inventoryId = String(req.body.inventoryId || '');
    const targetItemId = String(req.body.targetItemId || '');

    if (!validUuid(inventoryId)) {
      throw new Error('Неверный исходный предмет');
    }

    if (!targetItemId) {
      throw new Error('Не выбран целевой предмет');
    }

    // Для всех игроков, включая администратора,
    // действуют настоящие шансы и обычные правила потери предмета.
    const { data, error } = await db.rpc('perform_upgrade', {
      p_telegram_id: user.id,
      p_inventory_id: inventoryId,
      p_target_item_id: targetItemId,
      p_is_admin: false
    });

    if (error) throw error;

    res.json(data);
  } catch (e) {
    sendError(res, e, 'Не удалось выполнить апгрейд');
  }
});

app.post('/api/admin/data', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const [items, orders, withdrawals, inventory] = await Promise.all([
      db.from('item_catalog').select('*').order('name'),
      db.from('orders').select('*').order('id', { ascending: false }).limit(100),
      db.from('withdrawal_requests').select('*').order('created_at', { ascending: false }).limit(100),
      db.from('inventory').select('*,item_catalog(name)').order('created_at', { ascending: false }).limit(100)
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
app.post('/api/admin/save-item', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const id = String(req.body.id || '').trim();
    const name = String(req.body.name || '').trim();
    const imageUrl = String(req.body.image_url || '').trim();
    const starsPrice = Number(req.body.stars_price);
    const sellPrice = Number(req.body.sell_price || 0);
    const chance = Number(req.body.upgrade_chance);

    if (!id || !name) throw new Error('Заполни ID и название');

    if (!Number.isSafeInteger(starsPrice) || starsPrice < 1) {
      throw new Error('Цена должна быть целым числом от 1');
    }

    if (!Number.isSafeInteger(sellPrice) || sellPrice < 0) {
      throw new Error('Неверная цена продажи');
    }

    if (!Number.isFinite(chance) || chance < 0 || chance > 100) {
      throw new Error('Шанс должен быть от 0 до 100');
    }

    if (imageUrl && !/^https:\/\/\S+$/i.test(imageUrl)) {
      throw new Error('Ссылка на изображение должна начинаться с https://');
    }

    const { error } = await db
      .from('item_catalog')
      .upsert({
        id,
        name,
        image_url: imageUrl || null,
        stars_price: starsPrice,
        sell_price: sellPrice,
        upgrade_chance: chance
      });

    if (error) throw error;

    res.json({ ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось сохранить предмет');
  }
});

app.post('/api/admin/grant-item', async (req, res) => {
  try {
    const user = getUser(req);
    requireAdmin(user);

    const telegramId = Number(req.body.telegramId);
    const itemId = String(req.body.itemId || '');

    if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
      throw new Error('Неверный Telegram ID');
    }

    if (!itemId) {
      throw new Error('Не выбран предмет');
    }

    const { error } = await db
      .from('inventory')
      .insert({
        telegram_id: telegramId,
        item_id: itemId
      });

    if (error) throw error;

    res.json({ ok: true });
  } catch (e) {
    sendError(res, e, 'Не удалось выдать предмет');
  }
});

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

bot.on('pre_checkout_query', async (query) => {
  try {
    const match = String(query.invoice_payload || '').match(
      /^ts_(order|item)_(\d+)_(\d+)$/
    );

    if (!match || String(query.from.id) !== match[3]) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Неверный заказ'
      });
    }

    const orderId = Number(match[2]);
    const type = match[1] === 'item' ? 'item' : 'currency';

    const { data: order, error } = await db
      .from('orders')
      .select('*')
      .eq('id', orderId)
      .eq('telegram_user_id', String(query.from.id))
      .eq('order_type', type)
      .eq('status', 'pending')
      .single();

    if (error || !order) {
      return bot.answerPreCheckoutQuery(query.id, false, {
        error_message: 'Заказ не найден или уже оплачен'
      });
    }

    let expectedStars;

    if (type === 'item') {
      const { data: item, error: itemError } = await db
        .from('item_catalog')
        .select('stars_price')
        .eq('id', order.item_id)
        .single();

      if (itemError || !item) throw new Error('Предмет не найден');

      expectedStars = Number(item.stars_price);
    } else {
      expectedStars = calculateStars(Number(order.amount));
    }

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

bot.on('message', async (msg) => {
  if (!msg.successful_payment) return;

  try {
    const payment = msg.successful_payment;

    const match = String(payment.invoice_payload || '').match(
      /^ts_(order|item)_(\d+)_(\d+)$/
    );

    if (!match || String(msg.from.id) !== match[3]) {
      throw new Error('Неверные данные платежа');
    }

    const orderId = Number(match[2]);
    const type = match[1] === 'item' ? 'item' : 'currency';

    if (type === 'item') {
      const { error } = await db.rpc('complete_item_purchase', {
        p_order_id: orderId,
        p_telegram_id: msg.from.id,
        p_charge_id: payment.telegram_payment_charge_id
      });

      if (error) throw error;

      await bot.sendMessage(
        msg.chat.id,
        '✅ Предмет куплен и добавлен в твой инвентарь!'
      );

      await bot.sendMessage(
        ADMIN_ID,
        `🛍 Покупка предмета\nИгрок: ${msg.from.id}\nЗаказ: ${orderId}\nОплата: ${payment.total_amount} Stars`
      );
    } else {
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

      const { error: updateError } = await db
        .from('orders')
        .update({
          status: 'paid',
          telegram_payment_charge_id: payment.telegram_payment_charge_id
        })
        .eq('id', orderId)
        .eq('status', 'pending');

      if (updateError) throw updateError;

      await bot.sendMessage(
        msg.chat.id,
        '✅ Оплата прошла! Заказ отправлен администратору на обработку.'
      );

      await bot.sendMessage(
        ADMIN_ID,
        `💰 Оплачен заказ\nИгрок: ${msg.from.id}\nСумма: ${formatNumber(order.amount)} виртов\nНик: ${order.game_nickname}\nИгровой счёт: ${order.game_bank_account}\nЗаказ: ${orderId}`
      );
    }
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

app.listen(PORT, () => {
  console.log(`TRUE STORE запущен на порту ${PORT}`);
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled rejection:', error);
});
