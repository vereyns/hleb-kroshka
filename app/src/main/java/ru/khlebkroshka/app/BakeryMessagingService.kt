package ru.khlebkroshka.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class BakeryMessagingService : FirebaseMessagingService() {
    private fun optedIn() = getSharedPreferences("bakery", MODE_PRIVATE).getBoolean("push", false)

    override fun onMessageReceived(message: RemoteMessage) {
        val uid = FirebaseAuth.getInstance().currentUser?.uid ?: return
        if (!optedIn() || message.data["uid"] != uid || message.data["type"] != "order_status") return
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val order = message.data["order"] ?: return
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("orders", "Заказы", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        manager.notify(order, 1, NotificationCompat.Builder(this, "orders")
            .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("Хлеб & Крошка")
            .setContentText("Статус заказа изменён.").setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(open).setAutoCancel(true).build())
    }

    override fun onNewToken(token: String) {
        if (!optedIn() || FirebaseAuth.getInstance().currentUser == null) return
        FirebaseFunctions.getInstance().getHttpsCallable("registerToken").call(mapOf("token" to token))
    }
}
