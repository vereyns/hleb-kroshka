package ru.khlebkroshka.app

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.MemoryCacheSettings
import com.google.firebase.firestore.MetadataChanges
import com.google.firebase.firestore.Query
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.FirebaseFunctionsException
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.util.UUID

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val configured = FirebaseApp.initializeApp(this) != null
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(
                primary = Color(0xFF804321), surface = Color(0xFFFFF8EE), background = Color(0xFFFFF8EE),
            )) {
                Surface(Modifier.fillMaxSize()) {
                    if (configured) BakeryScreen() else Text(
                        "Добавьте конфигурацию Firebase для этого приложения.",
                        Modifier.padding(24.dp),
                    )
                }
            }
        }
    }
}

private val firestore by lazy {
    FirebaseFirestore.getInstance().apply {
        firestoreSettings = FirebaseFirestoreSettings.Builder()
            .setLocalCacheSettings(MemoryCacheSettings.newBuilder().build()).build()
    }
}
private enum class Page(val title: String) {
    Catalog("Каталог"), Cart("Корзина"), Orders("Заказы"), Stock("Остатки"), Account("Аккаунт")
}

@Composable
private fun BakeryScreen() {
    val context = LocalContext.current
    val isStaff = context.packageName.endsWith(".staff")
    val auth = remember { FirebaseAuth.getInstance() }
    val db = firestore
    val actions = remember { BakeryActions(context.applicationContext) }
    val scope = rememberCoroutineScope()
    var uid by remember { mutableStateOf(auth.currentUser?.uid) }
    var branchId by remember(uid) { mutableStateOf("") }
    var membership by remember(uid) { mutableStateOf<DocumentSnapshot?>(null) }
    var locations by remember { mutableStateOf<List<DocumentSnapshot>>(emptyList()) }
    var page by remember(uid) { mutableStateOf(if (uid == null && isStaff) Page.Account else if (isStaff) Page.Orders else Page.Catalog) }
    val memberBranch = membership?.takeIf { it.getBoolean("active") == true }?.getString("branch").orEmpty()
    val branch = if (isStaff) memberBranch else branchId
    val location = locations.firstOrNull { it.id == branch }
    var products by remember(branch) { mutableStateOf<List<DocumentSnapshot>>(emptyList()) }
    var orders by remember(uid, memberBranch) { mutableStateOf<List<DocumentSnapshot>>(emptyList()) }
    var cart by remember(uid, branch) { mutableStateOf<Map<String, Int>>(emptyMap()) }
    var message by remember { mutableStateOf("") }
    val run: (suspend () -> String) -> Unit = { task -> actions.run(scope, { message = it }, task) }

    DisposableEffect(auth) {
        val listener = FirebaseAuth.AuthStateListener { uid = it.currentUser?.uid }
        auth.addAuthStateListener(listener)
        onDispose { auth.removeAuthStateListener(listener) }
    }
    DisposableEffect(db) {
        val listener = db.collection("branches").limit(100).addSnapshotListener { snap, error ->
            if (error != null) message = "Не удалось загрузить филиалы."
            locations = snap?.documents.orEmpty().sortedBy { it.getString("name") }
        }
        onDispose { listener.remove() }
    }
    DisposableEffect(uid) {
        val listener = if (isStaff) uid?.let {
            db.collection("staff").document(it).addSnapshotListener(MetadataChanges.INCLUDE) { snap, error ->
                membership = snap?.takeIf { it.exists() && !it.metadata.isFromCache }
                if (error != null) message = "Не удалось проверить доступ сотрудника."
            }
        } else null
        onDispose { listener?.remove() }
    }
    DisposableEffect(branch) {
        val listener = branch.takeIf(String::isNotEmpty)?.let {
            db.collection("branches").document(it).collection("products").limit(200)
                .addSnapshotListener { snap, error ->
                    products = snap?.documents.orEmpty().sortedBy { product -> product.getString("name") }
                    if (error != null) message = "Не удалось загрузить товары."
                }
        }
        onDispose { listener?.remove() }
    }
    DisposableEffect(uid, memberBranch) {
        val query = when {
            uid == null -> null
            isStaff && memberBranch.isEmpty() -> null
            isStaff -> db.collection("orders").whereEqualTo("branch", memberBranch)
            else -> db.collection("orders").whereEqualTo("uid", uid)
        }
        val listener = query?.orderBy("createdAt", Query.Direction.DESCENDING)?.limit(100)
            ?.addSnapshotListener(MetadataChanges.INCLUDE) { snap, error ->
                orders = if (snap?.metadata?.isFromCache == false) snap.documents else emptyList()
                if (error != null) message = "Не удалось загрузить заказы."
            }
        onDispose { listener?.remove() }
    }
    val pages = when {
        isStaff && memberBranch.isNotEmpty() -> listOf(Page.Orders, Page.Stock, Page.Account)
        isStaff -> listOf(Page.Account)
        uid != null -> listOf(Page.Catalog, Page.Cart, Page.Orders, Page.Account)
        else -> listOf(Page.Catalog, Page.Cart, Page.Account)
    }
    val selected = if (page in pages) page else pages.first()
    Column(Modifier.fillMaxSize().systemBarsPadding().imePadding()) {
        Text(if (isStaff) "Хлеб & Крошка · Сотрудники" else "Хлеб & Крошка",
            Modifier.padding(16.dp), style = MaterialTheme.typography.headlineSmall)
        ScrollableTabRow(selectedTabIndex = pages.indexOf(selected), edgePadding = 12.dp) {
            pages.forEach { screen ->
                val title = if (screen == Page.Cart && cart.isNotEmpty()) "Корзина · ${cart.values.sum()}" else screen.title
                Tab(selected == screen, onClick = { page = screen }, text = { Text(title) })
            }
        }
        if (actions.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (message.isNotEmpty()) Text(message, Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
        when (selected) {
            Page.Catalog -> Catalog(locations, branch, products, cart, actions.busy, { branchId = it }) {
                cart = cart + (it to ((cart[it] ?: 0) + 1))
            }
            Page.Cart -> Cart(location, products, cart, uid != null, actions.busy, { page = Page.Account },
                change = { product, delta ->
                    val count = (cart[product] ?: 0) + delta
                    cart = if (count < 1) cart - product else cart + (product to count)
                },
                submit = { payload, online ->
                    val customer = uid ?: return@Cart
                    run {
                        val response = actions.idempotent("createOrder", customer, payload)
                        cart = emptyMap()
                        page = Page.Orders
                        if (online) actions.pay(response["id"] as String) else "Заказ оформлен."
                    }
                })
            Page.Orders -> Orders(orders, isStaff, actions.busy, run, actions)
            Page.Stock -> Stock(products, uid.orEmpty(), branch, actions.busy, run, actions)
            Page.Account -> Account(auth, uid, memberBranch, isStaff, actions.busy, run, actions)
        }
    }
}

@Composable
private fun Catalog(
    locations: List<DocumentSnapshot>, branch: String, products: List<DocumentSnapshot>, cart: Map<String, Int>,
    busy: Boolean, select: (String) -> Unit, add: (String) -> Unit,
) {
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item { Text("Выберите филиал", style = MaterialTheme.typography.titleLarge) }
        items(locations, key = { "branch-" + it.id }) { location ->
            FilterChip(selected = location.id == branch, enabled = !busy, onClick = { select(location.id) },
                label = { Text(location.getString("name") ?: location.id) })
        }
        items(products, key = { "product-" + it.id }) { product ->
            val stock = product.getLong("stock") ?: 0
            ElevatedCard(Modifier.fillMaxWidth()) {
                product.getString("photoUrl")?.takeIf(String::isNotBlank)?.let { image ->
                    AsyncImage(image, product.getString("name"), Modifier.fillMaxWidth().height(160.dp),
                        contentScale = ContentScale.Crop)
                }
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text(product.getString("name").orEmpty(), style = MaterialTheme.typography.titleMedium)
                    Text(money(product.getLong("price") ?: 0))
                    Button(onClick = { add(product.id) }, enabled = !busy &&
                        (cart[product.id] ?: 0) < minOf(stock, 50L) && (product.id in cart || cart.size < 30)) {
                        Text(if (stock == 0L) "Нет в наличии" else "Добавить")
                    }
                }
            }
        }
    }
}

@Composable
private fun Cart(
    branch: DocumentSnapshot?, products: List<DocumentSnapshot>, cart: Map<String, Int>,
    signedIn: Boolean, busy: Boolean, signIn: () -> Unit, change: (String, Int) -> Unit,
    submit: (Map<String, Any>, Boolean) -> Unit,
) {
    var delivery by remember(branch?.id) { mutableStateOf(false) }
    var online by remember(branch?.id) { mutableStateOf(false) }
    var phone by remember { mutableStateOf("") }
    var address by remember { mutableStateOf("") }
    val available = products.associateBy { it.id }
    val fee = if (delivery) branch?.getLong("deliveryFee") ?: 0 else 0
    val total = cart.entries.sumOf { (id, count) -> (available[id]?.getLong("price") ?: 0) * count } + fee
    val complete = branch != null && cart.isNotEmpty() && cart.all { (id, count) ->
        (available[id]?.getLong("stock") ?: 0) >= count
    } && (!delivery || (branch.getBoolean("deliveryEnabled") == true && address.trim().length >= 5)) &&
        (!online || branch.getBoolean("onlineEnabled") == true) && phone.count(Char::isDigit) >= 7
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (cart.isEmpty()) item { Text("Корзина пуста.") }
        items(cart.entries.toList(), key = { it.key }) { (id, count) ->
            val product = available[id]
            Column {
                Text(product?.getString("name") ?: "Товар недоступен")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { change(id, -1) }, enabled = !busy) { Text("−") }
                    Text("$count шт.", Modifier.padding(8.dp))
                    OutlinedButton(onClick = { change(id, 1) }, enabled = !busy &&
                        count < minOf(product?.getLong("stock") ?: 0, 50L)) { Text("+") }
                }
            }
        }
        if (cart.isNotEmpty() && branch != null) item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(!delivery, { delivery = false }, label = { Text("Самовывоз") }, enabled = !busy)
                    FilterChip(delivery, { delivery = true }, label = { Text("Доставка") },
                        enabled = !busy && branch.getBoolean("deliveryEnabled") == true)
                }
                if (delivery) {
                    Field(address, { address = it }, "Адрес доставки")
                    Text("Доставка · ${money(fee)}")
                } else Text(branch.getString("pickupAddress").orEmpty())
                Field(phone, { phone = it }, "Телефон", KeyboardType.Phone)
                FilterChip(!online, { online = false }, label = { Text("При получении") }, enabled = !busy)
                FilterChip(online, { online = true }, label = { Text("Онлайн · ЮKassa") },
                    enabled = !busy && branch.getBoolean("onlineEnabled") == true)
                Text("Итого · ${money(total)}", style = MaterialTheme.typography.titleLarge)
                if (!signedIn) Button(onClick = signIn) { Text("Войти для оформления") }
                else Button(enabled = complete && !busy, onClick = {
                    submit(mapOf(
                        "branch" to branch.id, "items" to cart.toSortedMap().map { (id, count) ->
                            mapOf("product" to id, "qty" to count)
                        }, "method" to if (delivery) "delivery" else "pickup",
                        "address" to if (delivery) address.trim() else "", "phone" to phone.trim(),
                        "payment" to if (online) "online" else "cash", "expectedTotal" to total,
                    ), online)
                }) { Text("Оформить заказ") }
            }
        }
    }
}

@Composable
private fun Orders(
    orders: List<DocumentSnapshot>, isStaff: Boolean, busy: Boolean,
    run: (suspend () -> String) -> Unit, actions: BakeryActions,
) {
    var confirmation by remember { mutableStateOf<Pair<DocumentSnapshot, String>?>(null) }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (orders.isEmpty()) item { Text("Заказов пока нет.") }
        items(orders, key = { it.id }) { order ->
            val state = paymentLabel(order.getString("paymentStatus"))
            val online = order.getString("payment") == "online"
            ElevatedCard(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text("№${order.id.takeLast(8)} · ${statusLabel(order.getString("status"))}")
                    Text("${money(order.getLong("total") ?: 0)} · $state")
                    Text(listOf(if (order.getString("method") == "delivery") "Доставка" else "Самовывоз",
                        order.getString("address").orEmpty()).joinToString(" · "))
                    if (isStaff) Text(order.getString("phone").orEmpty())
                    (order.get("items") as? List<*>)?.filterIsInstance<Map<*, *>>()?.forEach {
                        Text("${it["name"]} × ${it["qty"]}")
                    }
                    if (isStaff) nextStatuses(order.getString("status"), order.getString("method")).forEach { status ->
                        OutlinedButton(onClick = { confirmation = order to status }, enabled = !busy) {
                            Text(statusLabel(status))
                        }
                    }
                    if (!isStaff && online && order.getString("status") == "new" &&
                        order.getString("paymentStatus") in listOf("due", "pending")) {
                        Button(enabled = !busy, onClick = { run { actions.pay(order.id) } }) { Text("Перейти к оплате") }
                    }
                    if (!isStaff && online && order.getString("paymentStatus") in listOf("pending", "refund_pending")) {
                        OutlinedButton(enabled = !busy, onClick = {
                            run { paymentLabel(actions.call("syncPayment", mapOf("order" to order.id))["status"] as? String) }
                        }) { Text("Проверить оплату") }
                    }
                }
            }
        }
    }
    confirmation?.let { (order, status) ->
        val receive = status == "completed" && order.getString("payment") != "online"
        AlertDialog(onDismissRequest = { confirmation = null },
            title = { Text(if (receive) "Подтвердите получение оплаты" else "Подтвердите действие") },
            text = { Text(statusLabel(status)) },
            confirmButton = {
                Button(enabled = !busy, onClick = {
                    confirmation = null
                    run {
                        actions.call("changeStatus", mapOf("order" to order.id, "status" to status, "received" to receive))
                        "Статус изменён."
                    }
                }) { Text("Подтвердить") }
            },
            dismissButton = { TextButton(onClick = { confirmation = null }) { Text("Назад") } })
    }
}

@Composable
private fun Stock(
    products: List<DocumentSnapshot>, uid: String, branch: String, busy: Boolean,
    run: (suspend () -> String) -> Unit, actions: BakeryActions,
) {
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(products, key = { it.id }) { product ->
            var delta by remember { mutableStateOf("") }
            val change = delta.replace('−', '-').trim().toIntOrNull()
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("${product.getString("name")} · ${product.getLong("stock")} шт.")
                Field(delta, { delta = it }, "Изменение, например −3 или 12")
                Button(enabled = !busy && change != null && change != 0 && change in -10000..10000, onClick = {
                    val amount = change ?: return@Button
                    run {
                        actions.idempotent("adjustStock", uid, mapOf("branch" to branch, "product" to product.id, "delta" to amount))
                        delta = ""
                        "Остаток обновлён."
                    }
                }) { Text("Изменить остаток") }
            }
        }
    }
}

@Composable
private fun Account(
    auth: FirebaseAuth, uid: String?, memberBranch: String, isStaff: Boolean, busy: Boolean,
    run: (suspend () -> String) -> Unit, actions: BakeryActions,
) {
    val context = LocalContext.current
    var email by remember { mutableStateOf("") }
    var password by remember(uid) { mutableStateOf("") }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
        if (allowed) run { actions.enablePush() }
    }
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (uid == null) {
            item { Field(email, { email = it }, "Почта", KeyboardType.Email) }
            item {
                OutlinedTextField(password, { password = it }, label = { Text("Пароль") }, singleLine = true,
                    modifier = Modifier.fillMaxWidth(), visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
            }
            item {
                val valid = !busy && email.contains('@') && password.length >= 6
                Button(enabled = valid, onClick = {
                    run { auth.signInWithEmailAndPassword(email.trim(), password).await(); "Вход выполнен." }
                }) { Text("Войти") }
                if (!isStaff) TextButton(enabled = valid, onClick = {
                    run {
                        val user = auth.createUserWithEmailAndPassword(email.trim(), password).await().user
                        user?.sendEmailVerification()?.await()
                        "Письмо для подтверждения отправлено."
                    }
                }) { Text("Зарегистрироваться") }
            }
        } else {
            if (isStaff) item {
                Text(if (memberBranch.isEmpty()) "Директор должен назначить вам филиал." else "Филиал · $memberBranch")
                androidx.compose.foundation.text.selection.SelectionContainer { Text("UID · $uid") }
            }
            if (!isStaff) item {
                if (auth.currentUser?.isEmailVerified != true) {
                    Text("Подтвердите почту перед оформлением заказа.")
                    TextButton(enabled = !busy, onClick = {
                        run {
                            auth.currentUser?.sendEmailVerification()?.await()
                            "Письмо для подтверждения отправлено."
                        }
                    }) { Text("Отправить письмо") }
                    TextButton(enabled = !busy, onClick = {
                        run {
                            auth.currentUser?.reload()?.await()
                            auth.currentUser?.getIdToken(true)?.await()
                            if (auth.currentUser?.isEmailVerified == true) "Почта подтверждена." else "Откройте ссылку из письма."
                        }
                    }) { Text("Проверить почту") }
                }
                OutlinedButton(enabled = !busy, onClick = {
                    if (Build.VERSION.SDK_INT >= 33 &&
                        context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                        permissions.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } else run { actions.enablePush() }
                }) { Text("Включить уведомления") }
            }
            item { TextButton(enabled = !busy, onClick = { run { actions.signOut(auth); "Вы вышли." } }) { Text("Выйти") } }
        }
    }
}

@Composable
private fun Field(value: String, update: (String) -> Unit, label: String, type: KeyboardType = KeyboardType.Text) {
    OutlinedTextField(value, update, modifier = Modifier.fillMaxWidth(), label = { Text(label) },
        singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = type))
}

private class BakeryActions(private val context: Context) {
    private val preferences = context.getSharedPreferences("bakery", Context.MODE_PRIVATE)
    var busy by mutableStateOf(false)
        private set

    fun run(scope: CoroutineScope, message: (String) -> Unit, task: suspend () -> String) {
        if (busy) return
        busy = true
        scope.launch {
            try { message(task()) }
            catch (error: CancellationException) { throw error }
            catch (error: FirebaseFunctionsException) {
                message(when (error.code) {
                    FirebaseFunctionsException.Code.INVALID_ARGUMENT, FirebaseFunctionsException.Code.FAILED_PRECONDITION,
                    FirebaseFunctionsException.Code.PERMISSION_DENIED, FirebaseFunctionsException.Code.NOT_FOUND,
                    FirebaseFunctionsException.Code.UNAVAILABLE -> error.message ?: "Не удалось выполнить операцию."
                    else -> "Не удалось выполнить операцию. Проверьте подключение."
                })
            }
            catch (_: Exception) { message("Не удалось выполнить операцию. Проверьте данные и подключение.") }
            finally { busy = false }
        }
    }

    @Suppress("UNCHECKED_CAST")
    suspend fun call(name: String, payload: Map<String, Any>): Map<String, Any> =
        FirebaseFunctions.getInstance().getHttpsCallable(name).call(payload).await().getData() as? Map<String, Any> ?: emptyMap()

    suspend fun idempotent(name: String, uid: String, payload: Map<String, Any>): Map<String, Any> {
        val key = MessageDigest.getInstance("SHA-256").digest("$name:$uid:$payload".toByteArray())
            .joinToString("") { "%02x".format(it) }
        val id = withContext(Dispatchers.IO) {
            preferences.getString(key, null) ?: UUID.randomUUID().toString().also {
                check(preferences.edit().putString(key, it).commit())
            }
        }
        val result = call(name, payload + ("requestId" to id))
        preferences.edit().remove(key).apply()
        return result
    }

    suspend fun pay(id: String): String {
        val result = call("startPayment", mapOf("order" to id))
        val url = (result["url"] as? String)?.let(Uri::parse)
        if (url?.scheme == "https") {
            context.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return "Проверьте статус заказа после оплаты."
        }
        return paymentLabel(result["status"] as? String)
    }

    suspend fun enablePush(): String {
        val messaging = FirebaseMessaging.getInstance()
        call("registerToken", mapOf("token" to messaging.token.await()))
        preferences.edit().putBoolean("push", true).apply()
        messaging.isAutoInitEnabled = true
        return "Уведомления включены."
    }

    suspend fun signOut(auth: FirebaseAuth) {
        preferences.edit().remove("push").apply()
        val messaging = FirebaseMessaging.getInstance()
        messaging.isAutoInitEnabled = false
        auth.signOut()
        context.getSystemService(NotificationManager::class.java).cancelAll()
        try { messaging.deleteToken().await() }
        catch (error: CancellationException) { throw error }
        catch (_: Exception) { /* Logged-out devices ignore stale data messages. */ }
    }
}
