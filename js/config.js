// Firebase settings for online play.
//
// Leave this as `null` to run in local test mode (every browser tab on one
// device is a separate player). To play online with friends, follow the
// "Turn on online play" steps in README.md and paste your web app config here:
//
// export const firebaseConfig = {
//   apiKey: "AIza...",
//   authDomain: "your-project.firebaseapp.com",
//   databaseURL: "https://your-project-default-rtdb.firebaseio.com",   // or ...firebasedatabase.app outside the US
//   projectId: "your-project",
//   storageBucket: "your-project.appspot.com",
//   messagingSenderId: "1234567890",
//   appId: "1:1234567890:web:abc123",
// };

export const firebaseConfig = {
  apiKey: "AIzaSyBCjMZDAxKKHoRXFZppIUiONG5litBmweo",
  authDomain: "teri-game.firebaseapp.com",
  projectId: "teri-game",
  storageBucket: "teri-game.firebasestorage.app",
  messagingSenderId: "739256478543",
  appId: "1:739256478543:web:6d7eed15ff7e99b203f33a"
};

// The one account allowed into the admin panel (?admin). It must match the
// email written in database.rules.json, which is what actually enforces it.
export const adminEmail = 'neiljaviya4@gmail.com';
