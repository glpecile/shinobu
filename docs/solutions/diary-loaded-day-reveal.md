# Keep a diary day's animated surface mounted

After Load more, a previously unknown day can become a selectable day with
activity. Putting its animated surface inside a conditional `View` or
`PresstableOpacity` remounts that surface when the wrapper changes. A CSS
transition needs the previous mounted value, so the active day appears at its
final opacity and scale instead of joining the reveal.

Keep the `AnimatedView` outside the changing press wrapper. Only the day content
changes parent; the animated surface retains its pending opacity and transform.
Keep the scale in the animated style, alongside the transition that targets
`transform`. In the browser check, `scale-90` supplied no computed transform;
the explicit transform produced a 0.9-to-1 transition.

The regression in `diary-activity.test.tsx` preserves the surface through loading
and checks that the day becomes selectable. A Chrome runtime check observed the
same surface complete both opacity and transform transitions in 200 ms, with
the twelfth day's 110 ms delay and no delay on its background shade.
