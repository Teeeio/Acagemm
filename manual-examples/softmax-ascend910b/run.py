import math
import torch
import torch.nn.functional as F

def run(i):
    z = i['x'] - i['x'].amax(-1, keepdim=True)
    e = torch.exp(z)
    return e / e.sum(-1, keepdim=True)
