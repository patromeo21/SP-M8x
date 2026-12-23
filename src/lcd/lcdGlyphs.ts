/**
 * SP-M8x LCD lettering (own drawings, no outside licence).
 * SMALL_GLYPHS: 5 x 7 letters, one character then seven base-36 rows ("_" is the space).
 * BIG_GLYPHS: the SPM8x Big Solid letters, "char:advance,left,top,width,rows"; a row is a hex bit pattern
 * followed by its height (base 36).
 */
export const SMALL_GLYPHS = [
  '0ehjlphe 14c4444e 2eh1248v 3v2421he 426aiv22 5vgu11he 668guhhe 7v124888 8ehhehhe 9ehhf12c Aehhhvhh Buhhuhhu',
  'Cehggghe Dsihhhis Evgguggv Fvgguggg Gehgnhhf Hhhhvhhh Ie44444e J72222ic Khikokih Lggggggv Mhrllhhh Nhhpljhh',
  'Oehhhhhe Puhhuggg Qehhhlid Ruhhukih Sfgge11u Tv444444 Uhhhhhhe Vhhhhha4 Whhhllla Xhha4ahh Yhhha444 Zv1248gv',
  '-000v000 /01248g0 .00000cc ·0004000 +044v440 #aavavaa :0cc0cc0 _0000000',
].join(' ');

export const BIG_GLYPHS = [
  '0:13,0,0,11,1fc2 7ff2 78fb 7ff2 1fc2|1:7,0,0,5,1f4 7f|2:15,0,0,13,7fc2 1fff2 1e0f2 3f2 fc2 1f02 7c01 1f002 1fff4',
  '3:15,0,0,13,7fc2 1fff2 1e0f2 f2 1fc3 f2 1e0f2 1fff2 7fc2|4:13,0,0,11,f2 3f2 7f2 1cf2 78f3 7ff4 f4',
  '5:13,0,0,11,7ff4 7804 7fc2 1ff2 f1 78f2 7ff2 1fc2',
  '6:15,0,0,13,7fc2 1fff2 1e0f2 1e002 1ffc2 1fff2 1e0f3 1fff2 7fc2|7:13,0,0,11,7ff4 f4 3f2 7c4 705',
  '8:15,0,0,13,7fc2 1fff2 1e0f4 7fc2 1fff2 1e0f3 1fff2 7fc2',
  '9:15,0,0,13,7fc2 1fff2 1e0f4 1fff2 7ff2 f1 1e0f2 1fff2 7fc2|A:15,0,0,13,c02 1f02 7fc2 1f3f2 1e0f3 1fff4 1e0f4',
  'B:15,0,0,13,1ffc2 1fff2 1e0f4 1ffc2 1fff2 1e0f3 1fff2 1ffc2|C:15,0,0,13,7fc2 1fff2 1f0f2 1e007 1f0f2 1fff2 7fc2',
  'D:15,0,0,13,1ffc2 1fff2 1e3f2 1e0f7 1e3f2 1fff2 1ffc2|E:13,0,0,11,7ff4 7804 7fc4 7803 7ff4',
  'F:13,0,0,11,7ff4 7804 7fc4 7807|G:15,0,0,13,7fc2 1fff2 1f0f2 1e002 1eff4 1e0f1 1f0f2 1fff2 7fc2',
  'H:15,0,0,13,1e0f8 1fff4 1e0f7|I:5,0,0,4,fj|J:13,0,0,11,fd 7bf2 7ff2 1fc2',
  'K:13,0,0,11,78f6 7bc2 7f02 7fc2 7bf1 78f6|L:11,0,0,9,1e0f 1ff4',
  'M:18,0,0,16,f0072 f81f2 fe7f2 ffff2 f7e72 f1872 f0077|N:16,0,0,15,7c0f4 7f0f4 7fcf1 7bcf3 7bff1 78ff4 783f2',
  'O:15,0,0,13,7fc2 1fff2 1f3f2 1e0f7 1f3f2 1fff2 7fc2|P:15,0,0,13,1ffc2 1fff2 1e0f6 1fff1 1ffc3 1e005',
  'Q:15,0,0,13,7fc2 1fff2 1f3f2 1e0f7 1f3f2 1fff2 7f02 ff2 3f2',
  'R:15,0,0,13,1ffc2 1fff2 1e0f5 1e0c1 1ffc2 1fff2 1e0f5',
  'S:15,0,0,13,7fc2 1fff2 1e0f2 1e002 1ffc1 7fc1 7ff2 f1 1e0f2 1fff2 7fc2|T:13,0,0,11,7ff4 70f',
  'U:15,0,0,13,1e0fd 1f3f2 1fff2 7fc2|V:15,0,0,13,1e0fb 1f3f2 7fc2 1f02 c02|W:20,0,0,18,3c787d 3ffff2 f87c2 20182',
  'X:15,0,0,13,1e0f4 1f3f2 7fc2 1f02 7fc2 1f3f1 1e0f6|Y:16,0,0,15,780f8 7c3f1 1c3c1 1ffc2 7f02 3c05',
  'Z:16,0,0,15,7fff4 3f2 fc2 3f02 7c02 1f001 7c002 7fff4|+:13,0,4,11,703 7ff4 704|-:13,0,8,11,7ff4',
  '/:11,0,0,9,f6 1c5 7c1 705 1e06',
].join('|');
