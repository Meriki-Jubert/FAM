package com.family.fams.notifications;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Receives Wi-Fi network connection broadcasts via ConnectivityManager.registerNetworkCallback(PendingIntent).
 * Works even when the FAMS app is completely closed, with zero GPS or location permissions.
 */
public class FamsHomeArrivalReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!PrefsStore.isSignedIn(context)
            || !PrefsStore.isStudentRole(context)
            || !PrefsStore.isAutoReturnTimeEnabled(context)) {
            return;
        }
        FamsHomeCheckWorker.enqueueOneShot(context, true, false);
    }
}
