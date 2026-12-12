package ru.khlebkroshka.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OrderLabelsTest {
    @Test fun deliveryRequiresHandoff() {
        assertEquals(listOf("delivering", "cancelled"), nextStatuses("ready", "delivery"))
        assertEquals(listOf("completed", "cancelled"), nextStatuses("ready", "pickup"))
        assertTrue(nextStatuses("cancelled", "pickup").isEmpty())
    }

    @Test fun separatesProcessingFromConfirmedMoney() {
        assertEquals("Возвращён", paymentLabel("refunded"))
        assertEquals("Ожидает подтверждения", paymentLabel("pending"))
        assertTrue(money(12505).contains("125,05"))
    }
}
