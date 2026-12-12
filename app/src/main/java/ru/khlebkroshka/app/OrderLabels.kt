package ru.khlebkroshka.app

import java.math.BigDecimal
import java.text.NumberFormat
import java.util.Locale

internal fun money(amount: Long): String =
    NumberFormat.getCurrencyInstance(Locale.forLanguageTag("ru-RU")).format(BigDecimal.valueOf(amount, 2))

internal fun statusLabel(status: String?) = when (status) {
    "new" -> "Принят"
    "accepted" -> "Подтверждён"
    "preparing" -> "Готовится"
    "ready" -> "Готов"
    "delivering" -> "У курьера"
    "completed" -> "Выдан"
    "cancelled" -> "Отменён"
    else -> "Статус недоступен"
}

internal fun paymentLabel(status: String?) = when (status) {
    "paid" -> "Оплачен"
    "pending" -> "Ожидает подтверждения"
    "refund_pending" -> "Возврат обрабатывается"
    "refunded" -> "Возвращён"
    "void" -> "Платёж отменён"
    else -> "Ожидает оплаты"
}

internal fun nextStatuses(status: String?, method: String?) = when (status) {
    "new" -> listOf("accepted", "cancelled")
    "accepted" -> listOf("preparing", "cancelled")
    "preparing" -> listOf("ready", "cancelled")
    "ready" -> listOf(if (method == "delivery") "delivering" else "completed", "cancelled")
    "delivering" -> listOf("completed")
    else -> emptyList()
}
