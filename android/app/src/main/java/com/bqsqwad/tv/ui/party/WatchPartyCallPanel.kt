package com.bqsqwad.tv.ui.party

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.bqsqwad.tv.data.party.PartyState
import com.bqsqwad.tv.data.party.WatchPartyRepository

/** Video and voice calls with the room. */
@Composable
fun WatchPartyCallPanel(
    partyId: String,
    room: PartyState,
    uid: String,
    isHost: Boolean,
    repo: WatchPartyRepository,
) {
    val inCall = room.participants.count { it.inCall }
    Box(Modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.Center) {
        Text(if (inCall > 0) "$inCall in the call on the website. Calls in the app are coming in the next update." else "Calls in the app are coming in the next update.")
    }
}
