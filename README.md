# Node Shift

A browser racing game that turns into a different game every time you drive through a node.

**Play in the browser:** https://mark00s02.github.io/Node_Shift/

To run your own copy instead:

1. Install [Node.js](https://nodejs.org) (version 20 or newer).
2. Double-click `play.bat`, or run `npm ci` and then `npm start`.

## Racing online

Up to six people can race. Friends only need the link above, or their own copy of the same version.

1. One person clicks **Race online**, then **Open a lobby**, and shares the 5-character code.
2. The others click **Race online**, type the code and join.
3. Everyone picks a car and a colour. The host picks the circuit and starts the race.

The first car to reach a node changes the style for everyone. A friend who joins during a race waits in the lobby for the next one.

The race runs through the host's browser, so it ends if the host closes the page. Players connect directly to each other, which lets them see each other's IP address: share codes only with people you know. Some strict networks block direct connections.

## Development

The website is the `gh-pages` branch: the game files plus the libraries from `node_modules`. It does not update when `main` changes, so push it again after a change.

`npm test` runs whole races without graphics, including an online one with network delay. Asset authors and licences are in [CREDITS.md](CREDITS.md).
